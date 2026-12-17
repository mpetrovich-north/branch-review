import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'node:test'
import { applyReviewFixes } from '../server/apply/cleanup-commits.js'
import {
  addComment,
  mutateComments,
  readComments,
  upsertMessageEdit,
  writeConfig,
} from '../server/review-store.js'
import { createFixtureRepo, git, type Fixture } from './helpers.js'

const FAKE_AGENT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'fake-plan-agent.mjs',
)

function agentEnv(scenario: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.com',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.com',
    BRANCH_REVIEW_APPLY_CMD: `"${process.execPath}" "${FAKE_AGENT}"`,
    FAKE_SCENARIO: scenario,
  }
}

async function configure(fixture: Fixture): Promise<void> {
  await writeConfig(fixture.repoPath, {
    baseBranch: 'main',
    reviewBranch: 'feat/sum',
    autoApplyDriver: 'cursor',
  })
}

async function addCommitComment(fixture: Fixture, body: string): Promise<string> {
  const file = await addComment(fixture.repoPath, 'feat/sum', 'main', {
    kind: 'commit',
    commitSha: fixture.reviewSha,
    body,
  })
  const created = file.comments.at(-1)
  assert.ok(created)
  return created.id
}

async function tip(fixture: Fixture): Promise<string> {
  const out = await git(fixture.repoPath, ['rev-parse', 'feat/sum'])
  return out.trim()
}

async function commitSubjects(fixture: Fixture): Promise<string[]> {
  const out = await git(fixture.repoPath, ['log', '--reverse', '--format=%s', 'main..feat/sum'])
  return out.trim().split('\n').filter(Boolean)
}

describe('applyReviewFixes', () => {
  test('when the only change is a saved commit message edit then the message is rewritten and no agent runs', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      await upsertMessageEdit(fixture.repoPath, 'feat/sum', 'main', fixture.reviewSha, {
        subject: 'Sum values, not count',
      })

      const env = agentEnv('no-report')
      const result = await applyReviewFixes(fixture.repoPath, { env })

      const subjects = await commitSubjects(fixture)
      assert.deepEqual(subjects, ['Sum values, not count'])
      assert.equal(result.messagesApplied, 1)
      assert.equal(result.historyRewritten, false)
    } finally {
      await fixture.cleanup()
    }
  })

  test('when an open comment is applied then it adds a new commit, links applyCommitSha, and resolves the comment', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      const id = await addCommitComment(fixture, 'Append comment marker to calc.js')

      const env = agentEnv('add-fix-commit')
      const result = await applyReviewFixes(fixture.repoPath, { env, mode: 'comments' })

      const subjects = await commitSubjects(fixture)
      const backupSha = (await git(fixture.repoPath, ['rev-parse', result.backupRef ?? 'missing'])).trim()
      const file = await readComments(fixture.repoPath, 'feat/sum', 'main')
      const comment = file.comments.find((entry) => entry.id === id)
      const headSha = await tip(fixture)
      assert.deepEqual(subjects, [
        'Sum item values instead of counting',
        'fix(review): Apply comment',
      ])
      assert.equal(backupSha, fixture.reviewSha)
      assert.equal(result.commentsApplied, 1)
      assert.equal(result.folded, 0)
      assert.equal(result.messagesApplied, 0)
      assert.equal(result.historyRewritten, false)
      assert.equal(comment?.resolved, true)
      assert.equal(comment?.applyCommitSha, headSha)
      assert.equal(comment?.replies?.at(-1)?.body, 'Added fix commit on top of HEAD.')
    } finally {
      await fixture.cleanup()
    }
  })

  test('when the agent tries to rewrite existing commits during comment apply then nothing is applied and the comment stays open', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      const id = await addCommitComment(fixture, 'Split this into calc and version commits')

      const env = agentEnv('split')
      await assert.rejects(
        () => applyReviewFixes(fixture.repoPath, { env, mode: 'comments' }),
        (error: Error & { status?: number }) => {
          assert.match(error.message, /rewrote existing commits/)
          assert.equal(error.status, 409)
          return true
        },
      )

      const file = await readComments(fixture.repoPath, 'feat/sum', 'main')
      const comment = file.comments.find((entry) => entry.id === id)
      assert.equal(await tip(fixture), fixture.reviewSha)
      assert.equal(comment?.resolved, undefined)
      assert.equal(comment?.applyingAt, undefined)
    } finally {
      await fixture.cleanup()
    }
  })

  test('when the review branch is not checked out then applying comments still appends the new commit', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      await addCommitComment(fixture, 'Append comment marker to calc.js')
      await git(fixture.repoPath, ['checkout', '--quiet', 'main'])

      const env = agentEnv('add-fix-commit')
      await applyReviewFixes(fixture.repoPath, { env, mode: 'comments' })

      const subjects = await commitSubjects(fixture)
      assert.deepEqual(subjects, [
        'Sum item values instead of counting',
        'fix(review): Apply comment',
      ])
    } finally {
      await fixture.cleanup()
    }
  })

  test('when two comments conflict then nothing is applied and each comment gets a reply that names the other', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      const firstId = await addCommitComment(fixture, 'Combine this with the next commit')
      const secondId = await addCommitComment(fixture, 'Keep this commit on its own')

      const env = agentEnv('conflict')
      await assert.rejects(
        () => applyReviewFixes(fixture.repoPath, { env }),
        (error: Error) => {
          assert.match(error.message, /Nothing was applied/)
          assert.ok(error.message.includes(firstId.slice(-8)))
          assert.ok(error.message.includes(secondId.slice(-8)))
          assert.match(error.message, /Conflicts with/)
          return true
        },
      )

      const file = await readComments(fixture.repoPath, 'feat/sum', 'main')
      const first = file.comments.find((entry) => entry.id === firstId)
      const second = file.comments.find((entry) => entry.id === secondId)
      const firstReply = first?.replies?.at(-1)?.body ?? ''
      assert.equal(await tip(fixture), fixture.reviewSha)
      assert.equal(first?.resolved, undefined)
      assert.equal(second?.resolved, undefined)
      assert.match(firstReply, /Conflicts with/)
      assert.ok(firstReply.includes(secondId.slice(-8)))
      assert.equal(first?.applyingAt, undefined)
    } finally {
      await fixture.cleanup()
    }
  })

  test('when the agent only answers a question then the comment resolves and the branch does not move', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      const id = await addCommitComment(fixture, 'Why sum instead of count?')

      const env = agentEnv('answer')
      const result = await applyReviewFixes(fixture.repoPath, { env })

      const file = await readComments(fixture.repoPath, 'feat/sum', 'main')
      const comment = file.comments.find((entry) => entry.id === id)
      assert.equal(await tip(fixture), fixture.reviewSha)
      assert.equal(result.historyRewritten, false)
      assert.equal(result.commentsAnswered, 1)
      assert.equal(comment?.resolved, true)
      assert.equal(comment?.replies?.at(-1)?.body, 'Because it adds the values.')
    } finally {
      await fixture.cleanup()
    }
  })

  test('when open comments, fixup commits, and message edits all exist then Stage 1 only applies comments and Stage 2 cleans up commits', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      const openId = await addCommitComment(fixture, 'Append comment marker to calc.js')
      await upsertMessageEdit(fixture.repoPath, 'feat/sum', 'main', fixture.reviewSha, {
        subject: 'Sum values, not count',
      })

      await git(fixture.repoPath, ['checkout', '--quiet', 'feat/sum'])
      await writeFile(path.join(fixture.repoPath, 'extra.txt'), 'from fixup\n', 'utf8')
      await git(fixture.repoPath, ['add', 'extra.txt'])
      await git(fixture.repoPath, [
        'commit',
        '--quiet',
        '-m',
        'fixup! Sum item values instead of counting',
      ])

      const stage1Env = agentEnv('add-fix-commit')
      const stage1 = await applyReviewFixes(fixture.repoPath, { env: stage1Env })

      const subjectsAfterStage1 = await commitSubjects(fixture)
      const fileAfterStage1 = await readComments(fixture.repoPath, 'feat/sum', 'main')
      const commentAfterStage1 = fileAfterStage1.comments.find((entry) => entry.id === openId)
      assert.equal(stage1.commentsApplied, 1)
      assert.equal(stage1.folded, 0)
      assert.equal(stage1.messagesApplied, 0)
      assert.deepEqual(subjectsAfterStage1, [
        'Sum item values instead of counting',
        'fixup! Sum item values instead of counting',
        'fix(review): Apply comment',
      ])
      assert.equal(commentAfterStage1?.resolved, true)
      assert.deepEqual(fileAfterStage1.messageEdits?.[fixture.reviewSha], {
        subject: 'Sum values, not count',
      })

      const stage2Env = agentEnv('no-report')
      const stage2 = await applyReviewFixes(fixture.repoPath, {
        env: stage2Env,
        mode: 'cleanup',
      })

      const subjectsAfterStage2 = await commitSubjects(fixture)
      const finalCalc = await git(fixture.repoPath, ['show', 'feat/sum:calc.js'])
      const finalExtra = await git(fixture.repoPath, ['show', 'feat/sum:extra.txt'])
      assert.equal(stage2.folded, 2)
      assert.equal(stage2.messagesApplied, 1)
      assert.equal(stage2.commentsApplied, 0)
      assert.deepEqual(subjectsAfterStage2, ['Sum values, not count'])
      assert.match(finalCalc, /\/\/ comment-applied/)
      assert.match(finalExtra, /from fixup/)
    } finally {
      await fixture.cleanup()
    }
  })

  test('when cleanup mode is requested while open comments remain then it rejects with 400', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      await addCommitComment(fixture, 'Still open')
      await upsertMessageEdit(fixture.repoPath, 'feat/sum', 'main', fixture.reviewSha, {
        subject: 'Sum values, not count',
      })

      const env = agentEnv('no-report')
      await assert.rejects(
        () => applyReviewFixes(fixture.repoPath, { env, mode: 'cleanup' }),
        (error: Error & { status?: number }) => {
          assert.match(error.message, /open comments remain/)
          assert.equal(error.status, 400)
          return true
        },
      )

      const subjects = await commitSubjects(fixture)
      assert.deepEqual(subjects, ['Sum item values instead of counting'])
    } finally {
      await fixture.cleanup()
    }
  })

  test('when the agent returns no report then nothing is applied', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      const id = await addCommitComment(fixture, 'Split this commit')

      const env = agentEnv('no-report')
      await assert.rejects(() => applyReviewFixes(fixture.repoPath, { env }), /did not return a report/)

      const file = await readComments(fixture.repoPath, 'feat/sum', 'main')
      const comment = file.comments.find((entry) => entry.id === id)
      assert.equal(await tip(fixture), fixture.reviewSha)
      assert.equal(comment?.resolved, undefined)
      assert.equal(comment?.applyingAt, undefined)
    } finally {
      await fixture.cleanup()
    }
  })

  test('when the agent leaves uncommitted changes then nothing is applied', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      await addCommitComment(fixture, 'Tidy calc')

      const env = agentEnv('dirty')
      await assert.rejects(() => applyReviewFixes(fixture.repoPath, { env }), /uncommitted changes/)

      assert.equal(await tip(fixture), fixture.reviewSha)
    } finally {
      await fixture.cleanup()
    }
  })

  test('when there is nothing to apply then it fails with a clear message', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      const env = agentEnv('no-report')
      await assert.rejects(() => applyReviewFixes(fixture.repoPath, { env }), /Nothing to apply/)
    } finally {
      await fixture.cleanup()
    }
  })

  test('when a review fix renames across commits then fold splits by path and does not conflict', async () => {
    const repoPath = await mkdtemp(path.join(tmpdir(), 'branch-review-fold-'))
    try {
      await git(repoPath, ['init', '--quiet', '--initial-branch=main'])
      await writeFile(path.join(repoPath, 'base.txt'), 'base\n', 'utf8')
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'base'])

      await git(repoPath, ['checkout', '--quiet', '-b', 'feat/api'])
      await writeFile(path.join(repoPath, 'api.js'), 'export const SavedViews = {}\n', 'utf8')
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'add SavedViews api'])
      const commit1 = (await git(repoPath, ['rev-parse', 'HEAD'])).trim()

      await writeFile(
        path.join(repoPath, 'manager.js'),
        "import { SavedViews } from './api.js'\nexport const m = SavedViews\n",
        'utf8',
      )
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'add manager'])
      const commit2 = (await git(repoPath, ['rev-parse', 'HEAD'])).trim()

      await writeConfig(repoPath, {
        baseBranch: 'main',
        reviewBranch: 'feat/api',
        autoApplyDriver: 'cursor',
      })
      const commentsBeforeFix = await addComment(repoPath, 'feat/api', 'main', {
        kind: 'line',
        commitSha: commit1,
        path: 'api.js',
        line: 1,
        lineType: 'added',
        body: 'Add Api as a suffix so it is clear.',
      })
      const commentId = commentsBeforeFix.comments.at(-1)!.id

      await writeFile(path.join(repoPath, 'api.js'), 'export const SavedViewsApi = {}\n', 'utf8')
      await writeFile(
        path.join(repoPath, 'manager.js'),
        "import { SavedViewsApi } from './api.js'\nexport const m = SavedViewsApi\n",
        'utf8',
      )
      await git(repoPath, ['add', '-A'])
      await git(repoPath, [
        'commit',
        '--quiet',
        '-m',
        `fix(review): Add Api as a suffix so it is clear.\n\nApplies review comment ${commentId}.`,
      ])
      const fixSha = (await git(repoPath, ['rev-parse', 'HEAD'])).trim()

      await mutateComments(repoPath, 'feat/api', 'main', (file) => {
        const comment = file.comments.find((entry) => entry.id === commentId)
        assert.ok(comment)
        comment.resolved = true
        comment.applyCommitSha = fixSha
      })

      const env = agentEnv('no-report')
      const result = await applyReviewFixes(repoPath, { env })

      const subjects = (
        await git(repoPath, ['log', '--reverse', '--format=%s', 'main..feat/api'])
      )
        .trim()
        .split('\n')
      assert.deepEqual(subjects, ['add SavedViews api', 'add manager'])
      assert.equal(result.folded, 1)

      const apiAt1 = await git(repoPath, ['show', 'feat/api~1:api.js'])
      const managerAtTip = await git(repoPath, ['show', 'feat/api:manager.js'])
      assert.match(apiAt1, /SavedViewsApi/)
      assert.match(managerAtTip, /SavedViewsApi/)
      assert.doesNotMatch(apiAt1, /export const SavedViews =/)
    } finally {
      await rm(repoPath, { recursive: true, force: true })
    }
  })

  test('when the only change is a git fixup commit then it auto-squashes without running the agent', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      await git(fixture.repoPath, ['checkout', '--quiet', 'feat/sum'])
      await writeFile(path.join(fixture.repoPath, 'extra.txt'), 'from fixup\n', 'utf8')
      await git(fixture.repoPath, ['add', 'extra.txt'])
      await git(fixture.repoPath, [
        'commit',
        '--quiet',
        '-m',
        'fixup! Sum item values instead of counting',
      ])

      const env = agentEnv('no-report')
      const result = await applyReviewFixes(fixture.repoPath, { env })

      const subjects = await commitSubjects(fixture)
      const content = await git(fixture.repoPath, ['show', 'feat/sum:extra.txt'])
      assert.deepEqual(subjects, ['Sum item values instead of counting'])
      assert.equal(result.folded, 1)
      assert.equal(result.commentsApplied, 0)
      assert.equal(result.historyRewritten, false)
      assert.match(content, /from fixup/)
    } finally {
      await fixture.cleanup()
    }
  })

  test('when a git fixup commit conflicts during rebase then nothing is applied and the review branch stays at its original tip', async () => {
    const repoPath = await mkdtemp(path.join(tmpdir(), 'branch-review-fixup-conflict-'))
    try {
      await git(repoPath, ['init', '--quiet', '--initial-branch=main'])
      await writeFile(path.join(repoPath, 'shared.txt'), 'line-0\n', 'utf8')
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'base'])

      await git(repoPath, ['checkout', '--quiet', '-b', 'feat/conflict'])
      await writeFile(path.join(repoPath, 'shared.txt'), 'line-1\n', 'utf8')
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'feat: first edit'])

      await writeFile(path.join(repoPath, 'shared.txt'), 'line-2\n', 'utf8')
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'feat: second edit'])

      await writeFile(path.join(repoPath, 'shared.txt'), 'line-3\n', 'utf8')
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'fixup! feat: first edit'])
      const tipBefore = (await git(repoPath, ['rev-parse', 'feat/conflict'])).trim()

      await writeConfig(repoPath, {
        baseBranch: 'main',
        reviewBranch: 'feat/conflict',
        autoApplyDriver: 'cursor',
      })

      const env = agentEnv('no-report')
      await assert.rejects(
        () => applyReviewFixes(repoPath, { env, mode: 'cleanup' }),
        (error: Error & { status?: number }) => {
          assert.match(error.message, /Nothing was applied/)
          assert.equal(error.status, 409)
          return true
        },
      )

      const tipAfter = (await git(repoPath, ['rev-parse', 'feat/conflict'])).trim()
      assert.equal(tipAfter, tipBefore)
    } finally {
      await rm(repoPath, { recursive: true, force: true })
    }
  })
})
