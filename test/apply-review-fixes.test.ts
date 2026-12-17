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

  test('when a commit comment asks for a split then the commit is split, the old tip is kept, and the comment resolves', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      const id = await addCommitComment(fixture, 'Split this into calc and version commits')
      const oldTree = (await git(fixture.repoPath, ['rev-parse', 'feat/sum^{tree}'])).trim()

      const env = agentEnv('split')
      const result = await applyReviewFixes(fixture.repoPath, { env })

      const subjects = await commitSubjects(fixture)
      const newTree = (await git(fixture.repoPath, ['rev-parse', 'feat/sum^{tree}'])).trim()
      const backupSha = (await git(fixture.repoPath, ['rev-parse', result.backupRef ?? 'missing'])).trim()
      const file = await readComments(fixture.repoPath, 'feat/sum', 'main')
      const comment = file.comments.find((entry) => entry.id === id)
      const newShas = (await git(fixture.repoPath, ['rev-list', 'main..feat/sum'])).trim().split('\n')
      assert.deepEqual(subjects, ['Sum item values', 'Add version constant'])
      assert.equal(newTree, oldTree)
      assert.equal(backupSha, fixture.reviewSha)
      assert.equal(result.historyRewritten, true)
      assert.equal(comment?.resolved, true)
      assert.ok(newShas.includes(comment?.commitSha ?? ''))
      assert.equal(comment?.replies?.at(-1)?.body, 'Split into two commits.')
    } finally {
      await fixture.cleanup()
    }
  })

  test('when the review branch is not checked out then the split still moves the branch', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      await addCommitComment(fixture, 'Split this into calc and version commits')
      await git(fixture.repoPath, ['checkout', '--quiet', 'main'])

      const env = agentEnv('split')
      await applyReviewFixes(fixture.repoPath, { env })

      const subjects = await commitSubjects(fixture)
      assert.deepEqual(subjects, ['Sum item values', 'Add version constant'])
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

  test('when the agent reports applied without rewriting then comments resolve and fix commits still fold', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      const openId = await addCommitComment(fixture, 'Put the 404 check first')

      await git(fixture.repoPath, ['checkout', '--quiet', 'feat/sum'])
      await writeFile(path.join(fixture.repoPath, 'note.txt'), 'tip fix\n', 'utf8')
      await git(fixture.repoPath, ['add', 'note.txt'])
      await git(fixture.repoPath, [
        'commit',
        '--quiet',
        '-m',
        `fix(review): Put the 404 check first\n\nApplies review comment ${openId}.`,
      ])

      const env = agentEnv('already-applied')
      const result = await applyReviewFixes(fixture.repoPath, { env })

      const subjects = await commitSubjects(fixture)
      const file = await readComments(fixture.repoPath, 'feat/sum', 'main')
      const openComment = file.comments.find((entry) => entry.id === openId)
      assert.equal(result.folded, 1)
      assert.equal(result.commentsApplied, 1)
      assert.equal(result.historyRewritten, false)
      assert.deepEqual(subjects, ['Sum item values instead of counting'])
      assert.equal(openComment?.resolved, true)
      assert.equal(openComment?.replies?.at(-1)?.body, 'Already present at the tip.')
      assert.match(await git(fixture.repoPath, ['show', 'feat/sum:note.txt']), /tip fix/)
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

  test('when an open comment and a later fixup commit touch the same file then fixup folds first and the comment applies cleanly', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      const commentFile = await addComment(fixture.repoPath, 'feat/sum', 'main', {
        kind: 'line',
        commitSha: fixture.reviewSha,
        path: 'calc.js',
        line: 1,
        lineType: 'added',
        body: 'Append comment marker to calc.js',
      })
      const commentId = commentFile.comments.at(-1)!.id

      await git(fixture.repoPath, ['checkout', '--quiet', 'feat/sum'])
      const existingCalc = await git(fixture.repoPath, ['show', 'feat/sum:calc.js'])
      await writeFile(
        path.join(fixture.repoPath, 'calc.js'),
        `${existingCalc}// from-fixup\n`,
        'utf8',
      )
      await git(fixture.repoPath, ['add', 'calc.js'])
      await git(fixture.repoPath, [
        'commit',
        '--quiet',
        '-m',
        'fixup! Sum item values instead of counting',
      ])

      const env = agentEnv('append-comment-marker')
      const result = await applyReviewFixes(fixture.repoPath, { env })

      const subjects = await commitSubjects(fixture)
      const finalCalc = await git(fixture.repoPath, ['show', 'feat/sum:calc.js'])
      const updatedFile = await readComments(fixture.repoPath, 'feat/sum', 'main')
      const comment = updatedFile.comments.find((entry) => entry.id === commentId)
      assert.deepEqual(subjects, ['Sum item values instead of counting'])
      assert.equal(result.folded, 1)
      assert.equal(result.commentsApplied, 1)
      assert.match(finalCalc, /\/\/ from-fixup/)
      assert.match(finalCalc, /\/\/ comment-applied/)
      assert.equal(comment, undefined)
    } finally {
      await fixture.cleanup()
    }
  })

  test('when an open comment and a later fixup commit touch different files then the comment applies first and the fixup folds after', async () => {
    const repoPath = await mkdtemp(path.join(tmpdir(), 'branch-review-disjoint-'))
    try {
      await git(repoPath, ['init', '--quiet', '--initial-branch=main'])
      await writeFile(path.join(repoPath, 'base.txt'), 'base\n', 'utf8')
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'base'])

      await git(repoPath, ['checkout', '--quiet', '-b', 'feat/pair'])
      await writeFile(path.join(repoPath, 'alpha.txt'), 'alpha-v1\n', 'utf8')
      await writeFile(path.join(repoPath, 'beta.txt'), 'beta-v1\n', 'utf8')
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'feat: add pair'])
      const firstSha = (await git(repoPath, ['rev-parse', 'HEAD'])).trim()

      await writeFile(path.join(repoPath, 'beta.txt'), 'beta-v2\n', 'utf8')
      await git(repoPath, ['add', 'beta.txt'])
      await git(repoPath, ['commit', '--quiet', '-m', 'fixup! feat: add pair'])

      await writeConfig(repoPath, {
        baseBranch: 'main',
        reviewBranch: 'feat/pair',
        autoApplyDriver: 'cursor',
      })
      await addComment(repoPath, 'feat/pair', 'main', {
        kind: 'line',
        commitSha: firstSha,
        path: 'alpha.txt',
        line: 1,
        lineType: 'added',
        body: 'Update alpha.txt',
      })

      const env = agentEnv('edit-first-commit-alpha')
      const result = await applyReviewFixes(repoPath, { env })

      const subjects = (
        await git(repoPath, ['log', '--reverse', '--format=%s', 'main..feat/pair'])
      )
        .trim()
        .split('\n')
      const alphaContent = await git(repoPath, ['show', 'feat/pair:alpha.txt'])
      const betaContent = await git(repoPath, ['show', 'feat/pair:beta.txt'])
      assert.deepEqual(subjects, ['feat: add pair'])
      assert.equal(result.folded, 1)
      assert.equal(result.commentsApplied, 1)
      assert.match(alphaContent, /comment-fix/)
      assert.match(betaContent, /beta-v2/)
    } finally {
      await rm(repoPath, { recursive: true, force: true })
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
        () => applyReviewFixes(repoPath, { env }),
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

  test('when an open comment applies but a later fixup commit conflicts during fold then nothing is applied and the comment stays open', async () => {
    const repoPath = await mkdtemp(path.join(tmpdir(), 'branch-review-postfold-conflict-'))
    try {
      await git(repoPath, ['init', '--quiet', '--initial-branch=main'])
      await writeFile(path.join(repoPath, 'shared.txt'), 'line-0\n', 'utf8')
      await writeFile(path.join(repoPath, 'other.txt'), 'other-0\n', 'utf8')
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'base'])

      await git(repoPath, ['checkout', '--quiet', '-b', 'feat/conflict-open'])
      await writeFile(path.join(repoPath, 'shared.txt'), 'line-1\n', 'utf8')
      await writeFile(path.join(repoPath, 'other.txt'), 'other-1\n', 'utf8')
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'feat: first edit'])
      const firstSha = (await git(repoPath, ['rev-parse', 'HEAD'])).trim()

      await writeFile(path.join(repoPath, 'shared.txt'), 'line-2\n', 'utf8')
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'feat: second edit'])

      await writeFile(path.join(repoPath, 'shared.txt'), 'line-3\n', 'utf8')
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'fixup! feat: first edit'])
      const tipBefore = (await git(repoPath, ['rev-parse', 'feat/conflict-open'])).trim()

      await writeConfig(repoPath, {
        baseBranch: 'main',
        reviewBranch: 'feat/conflict-open',
        autoApplyDriver: 'cursor',
      })
      const created = await addComment(repoPath, 'feat/conflict-open', 'main', {
        kind: 'line',
        commitSha: firstSha,
        path: 'other.txt',
        line: 1,
        lineType: 'added',
        body: 'Check other.txt',
      })
      const commentId = created.comments.at(-1)!.id

      const env = agentEnv('already-applied')
      await assert.rejects(
        () => applyReviewFixes(repoPath, { env }),
        (error: Error & { status?: number }) => {
          assert.match(error.message, /Nothing was applied/)
          assert.equal(error.status, 409)
          return true
        },
      )

      const tipAfter = (await git(repoPath, ['rev-parse', 'feat/conflict-open'])).trim()
      const fileAfter = await readComments(repoPath, 'feat/conflict-open', 'main')
      const commentAfter = fileAfter.comments.find((entry) => entry.id === commentId)
      assert.equal(tipAfter, tipBefore)
      assert.equal(commentAfter?.resolved, undefined)
    } finally {
      await rm(repoPath, { recursive: true, force: true })
    }
  })
})
