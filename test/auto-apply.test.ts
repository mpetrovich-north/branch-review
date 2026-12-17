import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, test } from 'node:test'
import { tickRepo } from '../server/apply/orchestrator.js'
import {
  addComment,
  addCommentReply,
  readComments,
  updateComment,
  writeConfig,
} from '../server/review-store.js'
import type { ReviewConfig } from '../server/schema.js'
import { createFakeBin, createFixtureRepo, git, type Fixture } from './helpers.js'

type EnvPatch = Record<string, string>

/** Runs `body` with extra environment variables, then restores the old values. */
async function withEnv(patch: EnvPatch, body: () => Promise<void>): Promise<void> {
  const saved: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(patch)) {
    saved[key] = process.env[key]
    process.env[key] = value
  }
  try {
    await body()
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

const GIT_IDENTITY: EnvPatch = {
  GIT_AUTHOR_NAME: 'Fixture',
  GIT_AUTHOR_EMAIL: 'fixture@example.com',
  GIT_COMMITTER_NAME: 'Fixture',
  GIT_COMMITTER_EMAIL: 'fixture@example.com',
}

async function seedSentComment(
  fixture: Fixture,
  config: Partial<ReviewConfig>,
  body: string,
): Promise<string> {
  await writeConfig(fixture.repoPath, {
    baseBranch: 'main',
    reviewBranch: 'feat/sum',
    ...config,
  })
  const file = await addComment(fixture.repoPath, 'feat/sum', 'main', {
    kind: 'line',
    commitSha: fixture.reviewSha,
    path: 'calc.js',
    line: 4,
    lineType: 'added',
    body,
  })
  const created = file.comments.at(-1)
  assert.ok(created)
  await updateComment(fixture.repoPath, 'feat/sum', 'main', created.id, { dispatched: true })
  return created.id
}

async function readOne(fixture: Fixture, id: string) {
  const file = await readComments(fixture.repoPath, 'feat/sum', 'main')
  const comment = file.comments.find((entry) => entry.id === id)
  assert.ok(comment)
  return comment
}

describe('tickRepo', () => {
  test('when a fixup has commit guidance then auto apply and resend leave it for cleanup', async (t) => {
    const fixture = await createFixtureRepo()
    t.after(fixture.cleanup)
    const { repoPath, reviewSha } = fixture
    await git(repoPath, ['commit', '--allow-empty', `--fixup=${reviewSha}`])
    const head = await git(repoPath, ['rev-parse', 'HEAD'])
    await writeConfig(repoPath, {
      baseBranch: 'main',
      reviewBranch: 'feat/sum',
      autoApply: true,
      autoApplyDriver: 'cursor',
    })
    const file = await addComment(repoPath, 'feat/sum', 'main', {
      kind: 'commit',
      commitSha: head.trim(),
      body: 'Split this fixup.',
    })
    const id = file.comments[0]!.id
    const bin = await createFakeBin({ 'cursor-agent': 'echo ALREADY_APPLIED' })
    t.after(bin.cleanup)

    await addCommentReply(repoPath, 'feat/sum', 'main', id, { body: 'Fold by owner.' })
    await updateComment(repoPath, 'feat/sum', 'main', id, { dispatched: true })
    await withEnv({ PATH: `${bin.dir}:${process.env.PATH}` }, () => tickRepo(repoPath))

    const comment = await readOne(fixture, id)
    assert.equal(file.comments[0]?.dispatched, undefined)
    assert.equal(comment.resolved, undefined)
    assert.equal(comment.dispatched, undefined)
    assert.equal(comment.applyError, undefined)
    assert.equal(comment.replies?.length, 1)
  })

  test('when the cursor cli edits a file then the change lands on the review branch and the comment resolves', async () => {
    const fixture = await createFixtureRepo()
    const bin = await createFakeBin({
      'cursor-agent': 'echo "// applied by the agent" >> calc.js\necho done',
    })
    try {
      const id = await seedSentComment(fixture, { autoApplyDriver: 'cursor' }, 'Rename sum to total')
      await withEnv({ ...GIT_IDENTITY, PATH: `${bin.dir}:${process.env.PATH}` }, () =>
        tickRepo(fixture.repoPath),
      )

      const comment = await readOne(fixture, id)
      const tipSubject = (await git(fixture.repoPath, ['log', '-1', '--format=%s', 'feat/sum'])).trim()
      const tipSource = await git(fixture.repoPath, ['show', 'feat/sum:calc.js'])
      assert.equal(comment.resolved, true)
      assert.ok(comment.applyCommitSha)
      assert.equal(comment.applyError, undefined)
      const shortSha = comment.applyCommitSha.slice(0, 7)
      assert.equal(comment.replies?.length, 1)
      assert.equal(comment.replies?.[0]?.role, 'agent')
      assert.equal(comment.replies?.[0]?.body, `Applied in commit ${shortSha}.`)
      assert.equal(tipSubject, 'fixup! Sum item values instead of counting')
      assert.match(tipSource, /applied by the agent/)
    } finally {
      await bin.cleanup()
      await fixture.cleanup()
    }
  })

  test('when the comment is a question then the cli runs in read-only ask mode and its answer is added as a reply', async () => {
    const fixture = await createFixtureRepo()
    const bin = await createFakeBin({
      'cursor-agent': 'printf "%s\\n" "$@" > "$RECORD"\necho "Because it adds the values."',
    })
    const record = path.join(fixture.repoPath, '..', `record-${path.basename(fixture.repoPath)}.txt`)
    try {
      const id = await seedSentComment(
        fixture,
        { autoApplyDriver: 'cursor' },
        'Why is there a loop here?',
      )
      await withEnv(
        { ...GIT_IDENTITY, PATH: `${bin.dir}:${process.env.PATH}`, RECORD: record },
        () => tickRepo(fixture.repoPath),
      )

      const comment = await readOne(fixture, id)
      const recorded = await readFile(record, 'utf8')
      const argLines = recorded.trim().split('\n')
      const prompt = argLines.join('\n')
      const agentReplies = (comment.replies ?? []).filter((reply) => reply.role === 'agent')
      assert.equal(comment.resolved, undefined)
      assert.equal(comment.resolvedAt, undefined)
      assert.equal(comment.dispatched, undefined)
      assert.equal(comment.dispatchedAt, undefined)
      assert.equal(comment.applyingAt, undefined)
      assert.equal(comment.applyError, undefined)
      assert.equal(agentReplies.at(-1)?.body, 'Because it adds the values.')
      assert.ok(argLines.includes('--mode'))
      assert.ok(argLines.includes('ask'))
      assert.ok(!argLines.includes('--force'))
      assert.match(prompt, /Commit and diff context/)
      assert.match(prompt, /sum = sum \+ item\.value/)
    } finally {
      await bin.cleanup()
      await fixture.cleanup()
    }
  })

  test('when a question thread gets a clarifying follow-up then the cli stays in ask mode without committing', async () => {
    const fixture = await createFixtureRepo()
    const bin = await createFakeBin({
      'cursor-agent': 'printf "%s\\n" "$@" > "$RECORD"\necho "It removes whitespace from JSON output."',
    })
    const record = path.join(fixture.repoPath, '..', `record-${path.basename(fixture.repoPath)}.txt`)
    try {
      const id = await seedSentComment(fixture, { autoApplyDriver: 'cursor' }, 'What does this do?')
      await withEnv(
        { ...GIT_IDENTITY, PATH: `${bin.dir}:${process.env.PATH}`, RECORD: record },
        () => tickRepo(fixture.repoPath),
      )

      await addCommentReply(fixture.repoPath, 'feat/sum', 'main', id, {
        body: 'I meant specifically the loop line',
      })
      await updateComment(fixture.repoPath, 'feat/sum', 'main', id, { dispatched: true })
      await withEnv(
        { ...GIT_IDENTITY, PATH: `${bin.dir}:${process.env.PATH}`, RECORD: record },
        () => tickRepo(fixture.repoPath),
      )

      const comment = await readOne(fixture, id)
      const tipAfter = (await git(fixture.repoPath, ['rev-parse', 'feat/sum'])).trim()
      const recorded = await readFile(record, 'utf8')
      const argLines = recorded.trim().split('\n')
      const agentReplies = (comment.replies ?? []).filter((reply) => reply.role === 'agent')
      assert.equal(tipAfter, fixture.reviewSha)
      assert.equal(comment.applyCommitSha, undefined)
      assert.equal(comment.resolved, undefined)
      assert.equal(comment.resolvedAt, undefined)
      assert.equal(comment.dispatched, undefined)
      assert.equal(agentReplies.length, 2)
      assert.ok(argLines.includes('--mode'))
      assert.ok(argLines.includes('ask'))
      assert.ok(!argLines.includes('--force'))
    } finally {
      await bin.cleanup()
      await fixture.cleanup()
    }
  })

  test('when the cli is not signed in then the comment is returned to the reviewer with the reason', async () => {
    const fixture = await createFixtureRepo()
    const bin = await createFakeBin({ 'cursor-agent': 'echo "Not logged in" >&2\nexit 1' })
    try {
      const id = await seedSentComment(fixture, { autoApplyDriver: 'cursor' }, 'Rename sum to total')
      await withEnv({ ...GIT_IDENTITY, PATH: `${bin.dir}:${process.env.PATH}` }, () =>
        tickRepo(fixture.repoPath),
      )

      const comment = await readOne(fixture, id)
      assert.equal(comment.resolved, undefined)
      assert.equal(comment.dispatched, undefined)
      assert.match(comment.applyError ?? '', /Not logged in/)
      assert.match(comment.applyError ?? '', /agent login/)
    } finally {
      await bin.cleanup()
      await fixture.cleanup()
    }
  })

  test('when the agent commits in the worktree then the change is discarded and the comment keeps the reason', async () => {
    const fixture = await createFixtureRepo()
    const bin = await createFakeBin({
      'cursor-agent':
        'echo "// sneaky" >> calc.js\ngit add -A\ngit commit --quiet -m "agent commit"\necho done',
    })
    try {
      const id = await seedSentComment(fixture, { autoApplyDriver: 'cursor' }, 'Rename sum to total')
      await withEnv({ ...GIT_IDENTITY, PATH: `${bin.dir}:${process.env.PATH}` }, () =>
        tickRepo(fixture.repoPath),
      )

      const comment = await readOne(fixture, id)
      const tipAfter = (await git(fixture.repoPath, ['rev-parse', 'feat/sum'])).trim()
      assert.equal(tipAfter, fixture.reviewSha)
      assert.equal(comment.resolved, undefined)
      assert.equal(comment.dispatched, undefined)
      assert.match(comment.applyError ?? '', /only add new commits/)
    } finally {
      await bin.cleanup()
      await fixture.cleanup()
    }
  })

  test('when the agent says the comment needs a history rewrite then the comment waits for Apply comments', async () => {
    const fixture = await createFixtureRepo()
    const bin = await createFakeBin({ 'cursor-agent': 'echo HISTORY_REWRITE_NEEDED' })
    try {
      const id = await seedSentComment(
        fixture,
        { autoApplyDriver: 'cursor' },
        'Split this commit into two',
      )
      await withEnv({ ...GIT_IDENTITY, PATH: `${bin.dir}:${process.env.PATH}` }, () =>
        tickRepo(fixture.repoPath),
      )

      const comment = await readOne(fixture, id)
      const tipAfter = (await git(fixture.repoPath, ['rev-parse', 'feat/sum'])).trim()
      assert.equal(tipAfter, fixture.reviewSha)
      assert.equal(comment.resolved, undefined)
      assert.equal(comment.dispatched, undefined)
      assert.match(comment.applyError ?? '', /Apply comments/)
    } finally {
      await bin.cleanup()
      await fixture.cleanup()
    }
  })

  test('when the cherry-picked fix is already on the review branch then the comment resolves without an apply commit', async () => {
    const fixture = await createFixtureRepo()
    const bin = await createFakeBin({
      'cursor-agent': [
        'echo "// named handler" >> calc.js',
        `echo "// named handler" >> "${fixture.repoPath}/calc.js"`,
        `git -C "${fixture.repoPath}" add calc.js`,
        `git -C "${fixture.repoPath}" commit --quiet -m "fix(review): Apply named handlers across branch"`,
        'echo done',
      ].join('\n'),
    })
    try {
      const id = await seedSentComment(
        fixture,
        { autoApplyDriver: 'cursor' },
        'Move inline handler to named handler',
      )

      await withEnv({ ...GIT_IDENTITY, PATH: `${bin.dir}:${process.env.PATH}` }, () =>
        tickRepo(fixture.repoPath),
      )

      const comment = await readOne(fixture, id)
      const tipSubject = (await git(fixture.repoPath, ['log', '-1', '--format=%s', 'feat/sum'])).trim()
      const statusAfter = (await git(fixture.repoPath, ['status', '--porcelain'])).trim()
      assert.equal(comment.resolved, true)
      assert.equal(comment.applyError, undefined)
      assert.equal(comment.applyCommitSha, undefined)
      assert.equal(comment.dispatched, undefined)
      assert.equal(comment.replies?.length, 1)
      assert.equal(comment.replies?.[0]?.body, 'Changes are already present on the branch.')
      assert.equal(tipSubject, 'fix(review): Apply named handlers across branch')
      assert.equal(statusAfter, '')
    } finally {
      await bin.cleanup()
      await fixture.cleanup()
    }
  })

  test('when the agent replies ALREADY_APPLIED without file edits then the comment resolves without a commit', async () => {
    const fixture = await createFixtureRepo()
    const bin = await createFakeBin({ 'cursor-agent': 'echo ALREADY_APPLIED' })
    try {
      const id = await seedSentComment(
        fixture,
        { autoApplyDriver: 'cursor' },
        'Rename sum to total',
      )

      await withEnv({ ...GIT_IDENTITY, PATH: `${bin.dir}:${process.env.PATH}` }, () =>
        tickRepo(fixture.repoPath),
      )

      const comment = await readOne(fixture, id)
      const tipAfter = (await git(fixture.repoPath, ['rev-parse', 'feat/sum'])).trim()
      assert.equal(tipAfter, fixture.reviewSha)
      assert.equal(comment.resolved, true)
      assert.equal(comment.applyError, undefined)
      assert.equal(comment.applyCommitSha, undefined)
      assert.equal(comment.dispatched, undefined)
      assert.equal(comment.replies?.length, 1)
      assert.equal(comment.replies?.[0]?.body, 'Changes are already present on the branch.')
    } finally {
      await bin.cleanup()
      await fixture.cleanup()
    }
  })

  test('when the agent exits cleanly with text and no file changes then the error includes the bounded agent response', async () => {
    const fixture = await createFixtureRepo()
    const longNote = 'A'.repeat(450)
    const bin = await createFakeBin({ 'cursor-agent': `echo "${longNote}"` })
    try {
      const id = await seedSentComment(
        fixture,
        { autoApplyDriver: 'cursor' },
        'Rename sum to total',
      )

      await withEnv({ ...GIT_IDENTITY, PATH: `${bin.dir}:${process.env.PATH}` }, () =>
        tickRepo(fixture.repoPath),
      )

      const comment = await readOne(fixture, id)
      const tipAfter = (await git(fixture.repoPath, ['rev-parse', 'feat/sum'])).trim()
      const expectedPrefix = `The agent made no file changes. Agent response: ${'A'.repeat(397)}...`
      assert.equal(tipAfter, fixture.reviewSha)
      assert.equal(comment.resolved, undefined)
      assert.equal(comment.dispatched, undefined)
      assert.equal(comment.applyError, expectedPrefix)
    } finally {
      await bin.cleanup()
      await fixture.cleanup()
    }
  })

  test('when the agent exits cleanly with empty output and no file changes then the error gives the fallback guidance', async () => {
    const fixture = await createFixtureRepo()
    const bin = await createFakeBin({ 'cursor-agent': 'exit 0' })
    try {
      const id = await seedSentComment(
        fixture,
        { autoApplyDriver: 'cursor' },
        'Rename sum to total',
      )

      await withEnv({ ...GIT_IDENTITY, PATH: `${bin.dir}:${process.env.PATH}` }, () =>
        tickRepo(fixture.repoPath),
      )

      const comment = await readOne(fixture, id)
      assert.equal(comment.resolved, undefined)
      assert.equal(comment.dispatched, undefined)
      assert.equal(
        comment.applyError,
        'The agent made no file changes. Review the comment and retry, or apply the change locally.',
      )
    } finally {
      await bin.cleanup()
      await fixture.cleanup()
    }
  })
})
