import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test, type TestContext } from 'node:test'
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
  test('when guidance splits a fixup in one file then each hunk goes to its owner', async (t) => {
    const { repoPath, original, fix, second, fixture } = await buildRegroupFixture(t)
    await addComment(repoPath, 'feat/sum', 'main', {
      kind: 'commit',
      commitSha: fix,
      body: 'Split this commit and fold its pieces into the appropriate parents.',
    })
    await upsertMessageEdit(repoPath, 'feat/sum', 'main', second, { subject: 'Second owner' })
    await mutateComments(repoPath, 'feat/sum', 'main', (file) => {
      file.reviewedShas = [fixture.reviewSha, second, fix]
    })
    const env = agentEnv('regroup-split')

    const result = await applyReviewFixes(repoPath, { mode: 'cleanup', env })

    const firstFile = await git(repoPath, ['show', 'HEAD~1:calc.js'])
    const finalFile = await git(repoPath, ['show', 'HEAD:calc.js'])
    const trees = await git(repoPath, ['rev-parse', `${fix}^{tree}`, 'HEAD^{tree}'])
    const [before, after] = trees.trim().split('\n')
    const first = await git(repoPath, ['rev-parse', 'HEAD~1'])
    const backup = await git(repoPath, ['rev-parse', result.backupRef!])
    const file = await readComments(repoPath, 'feat/sum', 'main')
    const subject = await git(repoPath, ['show', '-s', '--format=%s', 'HEAD'])
    assert.equal(firstFile, `// sum fixed\n${original}`)
    assert.equal(finalFile, `// sum fixed\n${original}// second fixed\n`)
    assert.equal(before, after)
    assert.equal(backup.trim(), fix)
    assert.equal(subject.trim(), 'Second owner')
    assert.deepEqual(file.messageEdits, {})
    assert.equal(result.commentsApplied, 1)
    assert.equal(result.folded, 1)
    assert.equal(file.comments[0]?.resolved, true)
    assert.equal(file.comments[0]?.commitSha, first.trim())
    assert.deepEqual(file.reviewedShas, [first.trim(), result.headSha])
    assert.equal(
      file.comments[0]?.replies?.[0]?.body,
      `Folded into ${first.slice(0, 10)}, ${result.headSha.slice(0, 10)}.`,
    )
  })

  test('when a fixup comment selects a different owner then it overrides the recorded target', async (t) => {
    const { repoPath, original, fix, second } = await buildRegroupFixture(t)
    await addComment(repoPath, 'feat/sum', 'main', {
      kind: 'commit',
      commitSha: fix,
      body: `Fold all of this into ${second.slice(0, 10)}.`,
    })

    const result = await applyReviewFixes(repoPath, { env: agentEnv('regroup-redirect') })

    const first = await git(repoPath, ['show', 'HEAD~1:calc.js'])
    const file = await readComments(repoPath, 'feat/sum', 'main')
    assert.equal(first, original)
    assert.equal(file.comments[0]?.commitSha, result.headSha)
    assert.equal(file.comments[0]?.resolved, true)
  })

  test('when normal comments and guidance coexist then apply comments leaves guidance open', async (t) => {
    const { repoPath, fix, fixture } = await buildRegroupFixture(t)
    await addComment(repoPath, 'feat/sum', 'main', {
      kind: 'commit',
      commitSha: fix,
      body: 'Split this into the appropriate parents.',
    })
    await addCommitComment(fixture, 'Why sum instead of count?')

    const result = await applyReviewFixes(repoPath, { mode: 'comments', env: agentEnv('answer') })

    const file = await readComments(repoPath, 'feat/sum', 'main')
    assert.equal(result.headSha, fix)
    assert.equal(result.commentsAnswered, 1)
    assert.equal(file.comments[0]?.resolved, undefined)
    assert.equal(file.comments[1]?.resolved, true)
  })

  for (const [scenario, reason, expected] of [
    ['regroup-incomplete', 'omits a hunk', /do not reproduce/],
    ['regroup-redirect', 'ignores the split', /did not split/],
    ['regroup-wrong', 'selects the wrong owner', /Cannot confirm requested owner/],
    ['answer', 'answers without acting', /incomplete/],
  ] as const) {
    test(`when the regroup agent ${reason} then the fixup and guidance remain`, async (t) => {
      const { repoPath, fix, second } = await buildRegroupFixture(t)
      const body = scenario === 'regroup-wrong' ? `Fold into ${second}` : 'Split this fixup.'
      await addComment(repoPath, 'feat/sum', 'main', { kind: 'commit', commitSha: fix, body })

      await assert.rejects(applyReviewFixes(repoPath, { env: agentEnv(scenario) }), expected)

      const head = await git(repoPath, ['rev-parse', 'HEAD'])
      const file = await readComments(repoPath, 'feat/sum', 'main')
      assert.equal(head.trim(), fix)
      assert.equal(file.comments[0]?.resolved, undefined)
      assert.equal(file.comments[0]?.applyingAt, undefined)
    })
  }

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
        'fixup! Sum item values instead of counting',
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
        'fixup! Sum item values instead of counting',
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
        'fixup! Sum item values instead of counting',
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

  test('when a legacy review fix changes a later file then the agent resolves the conflict at the reviewed commit', async () => {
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

      const env = agentEnv('resolve-rename')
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

  test('when duplicate subjects and fixes share a file then each commit receives only its reviewed change', async () => {
    const fixture = await createFixtureRepo()
    const { repoPath, reviewSha } = fixture
    try {
      await configure(fixture)
      const calc = path.join(repoPath, 'calc.js')
      const original = await git(repoPath, ['show', 'HEAD:calc.js'])
      await writeFile(calc, `${original}// second\n`)
      await git(repoPath, ['commit', '-am', 'Sum item values instead of counting'])
      const second = await tip(fixture)
      await writeFile(calc, `// first fixed\n${original}// second\n`)
      await git(repoPath, [
        'commit',
        '-a',
        `--fixup=${reviewSha}`,
        '-m',
        `Review-Target: ${reviewSha}`,
      ])
      await writeFile(calc, `// first fixed\n${original}// second fixed\n`)
      await git(repoPath, ['commit', '-a', `--fixup=${second}`, '-m', `Review-Target: ${second}`])
      const oldTip = await tip(fixture)
      await upsertMessageEdit(repoPath, 'feat/sum', 'main', second, { subject: 'Second' })
      await mutateComments(repoPath, 'feat/sum', 'main', (file) => {
        file.reviewedShas = [reviewSha, second, oldTip]
      })

      const result = await applyReviewFixes(repoPath, { env: agentEnv('no-report') })

      const firstCalc = await git(repoPath, ['show', 'HEAD~1:calc.js'])
      const lastCalc = await git(repoPath, ['show', 'HEAD:calc.js'])
      const backup = await git(repoPath, ['rev-parse', result.backupRef!])
      const first = await git(repoPath, ['rev-parse', 'HEAD~1'])
      const file = await readComments(repoPath, 'feat/sum', 'main')
      const subjects = await commitSubjects(fixture)
      assert.equal(firstCalc, `// first fixed\n${original}`)
      assert.equal(lastCalc, `// first fixed\n${original}// second fixed\n`)
      assert.equal(backup.trim(), oldTip)
      assert.deepEqual(subjects, ['Sum item values instead of counting', 'Second'])
      assert.deepEqual(file.reviewedShas, [first.trim(), result.headSha])
      assert.deepEqual(file.messageEdits, {})
      assert.equal(result.folded, 2)
    } finally {
      await fixture.cleanup()
    }
  })

  test('when edits overlap then the agent resolves both the fixup and the later replay', async (t) => {
    const { repoPath } = await buildConflictFixture(t)

    const result = await applyReviewFixes(repoPath, { env: agentEnv('resolve-overlap') })

    const first = await git(repoPath, ['show', 'HEAD~1:shared.txt'])
    const second = await git(repoPath, ['show', 'HEAD:shared.txt'])
    assert.equal(first, 'line-1-fixed\n')
    assert.equal(second, 'line-3\n')
    assert.equal(result.folded, 1)
  })

  for (const [scenario, reason, expected] of [
    ['no-report', 'does not confirm resolution', /did not safely resolve/],
    ['resolve-markers', 'leaves conflict markers', /git .*diff --cached --check/],
    ['resolve-extra', 'writes an unrelated file', /unrelated changes/],
    ['resolve-wrong', 'changes the final tree', /final tree differs/],
  ] as const) {
    test(`when the agent ${reason} then cleanup keeps the original tip`, async (t) => {
      const { repoPath, tipBefore } = await buildConflictFixture(t)
      const env = agentEnv(scenario)

      await assert.rejects(
        applyReviewFixes(repoPath, { env }),
        (error: Error & { status?: number }) => {
          assert.match(error.message, /Nothing was applied/)
          assert.match(error.message, expected)
          assert.equal(error.status, 409)
          return true
        },
      )

      const tipAfter = await git(repoPath, ['rev-parse', 'feat/conflict'])
      assert.equal(tipAfter, tipBefore)
    })
  }
})

async function buildRegroupFixture(t: TestContext) {
  const fixture = await createFixtureRepo()
  t.after(fixture.cleanup)
  await configure(fixture)
  const { repoPath, reviewSha } = fixture
  const calc = path.join(repoPath, 'calc.js')
  const original = await git(repoPath, ['show', 'HEAD:calc.js'])
  await writeFile(calc, `${original}// second\n`)
  await git(repoPath, ['commit', '-am', 'Add second'])
  const second = await tip(fixture)
  await writeFile(calc, `// sum fixed\n${original}// second fixed\n`)
  const message = `Applies review comment C1.\nReview-Target: ${reviewSha}`
  await git(repoPath, ['commit', '-a', `--fixup=${reviewSha}`, '-m', message])
  const fix = await tip(fixture)
  return { fixture, repoPath, original, second, fix }
}

async function buildConflictFixture(t: TestContext) {
  const repoPath = await mkdtemp(path.join(tmpdir(), 'branch-review-fixup-conflict-'))
  t.after(() => rm(repoPath, { recursive: true, force: true }))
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
  const tipBefore = await git(repoPath, ['rev-parse', 'feat/conflict'])

  await writeConfig(repoPath, {
    baseBranch: 'main',
    reviewBranch: 'feat/conflict',
    autoApplyDriver: 'cursor',
  })

  return { repoPath, tipBefore }
}
