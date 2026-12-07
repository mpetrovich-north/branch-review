import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { test } from 'node:test'
import {
  cherryPickOntoReviewBranch,
  ensureReviewPublishWorktree,
  resolveReviewBranchGitCwd,
} from '../server/apply/worktree.js'
import { git, type Fixture, createFixtureRepo } from './helpers.ts'

async function commitOnBranch(repoPath: string, branch: string, fileBody: string): Promise<string> {
  await git(repoPath, ['checkout', '--quiet', branch])
  await writeFile(`${repoPath}/note.txt`, fileBody, 'utf8')
  await git(repoPath, ['add', 'note.txt'])
  await git(repoPath, ['commit', '--quiet', '-m', `Update on ${branch}`])
  return (await git(repoPath, ['rev-parse', 'HEAD'])).trim()
}

test('cherryPickOntoReviewBranch advances review branch while another branch is checked out', async (t) => {
  let fixture: Fixture | undefined
  t.after(async () => {
    await fixture?.cleanup()
  })

  fixture = await createFixtureRepo()
  const { repoPath } = fixture

  await git(repoPath, ['checkout', '--quiet', '-b', 'feat/review'])
  await writeFile(`${repoPath}/review.txt`, 'review\n', 'utf8')
  await git(repoPath, ['add', 'review.txt'])
  await git(repoPath, ['commit', '--quiet', '-m', 'Review branch seed'])

  await git(repoPath, ['checkout', '--quiet', '-b', 'feat/working'])
  await writeFile(`${repoPath}/working.txt`, 'work\n', 'utf8')
  await git(repoPath, ['add', 'working.txt'])
  await git(repoPath, ['commit', '--quiet', '-m', 'Working branch'])

  await git(repoPath, ['checkout', '--quiet', '-b', 'branch-review/auto-apply', 'feat/review'])
  const pickSha = await commitOnBranch(repoPath, 'branch-review/auto-apply', 'agent fix\n')

  await git(repoPath, ['checkout', '--quiet', 'feat/working'])
  const reviewTipBefore = (await git(repoPath, ['rev-parse', 'feat/review'])).trim()

  const reviewCommitSha = await cherryPickOntoReviewBranch(repoPath, 'feat/review', pickSha)
  const reviewTipAfter = (await git(repoPath, ['rev-parse', 'feat/review'])).trim()
  const workingHead = (await git(repoPath, ['rev-parse', 'HEAD'])).trim()
  const workingTip = (await git(repoPath, ['rev-parse', 'feat/working'])).trim()

  assert.notEqual(reviewTipBefore, reviewTipAfter)
  assert.equal(reviewTipAfter, reviewCommitSha)
  assert.equal(workingHead, workingTip)
  assert.equal((await git(repoPath, ['show', '-s', '--format=%s', reviewCommitSha])).trim(), 'Update on branch-review/auto-apply')
})

test('cherryPickOntoReviewBranch does not advance the wrong branch when publish worktree was on another branch', async (t) => {
  let fixture: Fixture | undefined
  t.after(async () => {
    await fixture?.cleanup()
  })

  fixture = await createFixtureRepo()
  const { repoPath } = fixture

  await git(repoPath, ['checkout', '--quiet', '-b', 'feat/review'])
  await writeFile(`${repoPath}/review.txt`, 'review\n', 'utf8')
  await git(repoPath, ['add', 'review.txt'])
  await git(repoPath, ['commit', '--quiet', '-m', 'Review seed'])

  await git(repoPath, ['checkout', '--quiet', '-b', 'feat/other'])
  await writeFile(`${repoPath}/other.txt`, 'other\n', 'utf8')
  await git(repoPath, ['add', 'other.txt'])
  await git(repoPath, ['commit', '--quiet', '-m', 'Other seed'])

  await git(repoPath, ['checkout', '--quiet', '-b', 'feat/working'])
  await writeFile(`${repoPath}/working.txt`, 'work\n', 'utf8')
  await git(repoPath, ['add', 'working.txt'])
  await git(repoPath, ['commit', '--quiet', '-m', 'Working seed'])

  const publishPath = `${repoPath}/.branch-review/worktrees/review-publish`
  await git(repoPath, ['worktree', 'add', publishPath, 'feat/review'])
  await git(publishPath, ['checkout', '--quiet', 'feat/other'])

  await git(repoPath, ['checkout', '--quiet', '-b', 'branch-review/auto-apply', 'feat/review'])
  const pickSha = await commitOnBranch(repoPath, 'branch-review/auto-apply', 'agent fix\n')

  await git(repoPath, ['checkout', '--quiet', 'feat/working'])
  const otherTipBefore = (await git(repoPath, ['rev-parse', 'feat/other'])).trim()
  const reviewTipBefore = (await git(repoPath, ['rev-parse', 'feat/review'])).trim()

  const reviewCommitSha = await cherryPickOntoReviewBranch(repoPath, 'feat/review', pickSha)
  const otherTipAfter = (await git(repoPath, ['rev-parse', 'feat/other'])).trim()
  const reviewTipAfter = (await git(repoPath, ['rev-parse', 'feat/review'])).trim()

  assert.equal(otherTipBefore, otherTipAfter)
  assert.notEqual(reviewTipBefore, reviewTipAfter)
  assert.equal(reviewTipAfter, reviewCommitSha)
})

test('ensureReviewPublishWorktree checks out review branch when publish worktree has dirty files', async (t) => {
  let fixture: Fixture | undefined
  t.after(async () => {
    await fixture?.cleanup()
  })

  fixture = await createFixtureRepo()
  const { repoPath } = fixture

  await git(repoPath, ['checkout', '--quiet', '-b', 'feat/review'])
  await writeFile(`${repoPath}/review.txt`, 'review\n', 'utf8')
  await git(repoPath, ['add', 'review.txt'])
  await git(repoPath, ['commit', '--quiet', '-m', 'Review seed'])

  await git(repoPath, ['checkout', '--quiet', '-b', 'feat/target', 'feat/review'])
  await writeFile(`${repoPath}/target.txt`, 'target\n', 'utf8')
  await git(repoPath, ['add', 'target.txt'])
  await git(repoPath, ['commit', '--quiet', '-m', 'Target tip'])

  await git(repoPath, ['checkout', '--quiet', '-b', 'feat/working'])

  const publishPath = await ensureReviewPublishWorktree(repoPath, 'feat/review')
  await writeFile(`${publishPath}/dirty.txt`, 'leftover agent edit\n', 'utf8')

  await ensureReviewPublishWorktree(repoPath, 'feat/target')

  const publishBranch = (await git(publishPath, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()
  const publishTip = (await git(publishPath, ['rev-parse', 'HEAD'])).trim()
  const targetTip = (await git(repoPath, ['rev-parse', 'feat/target'])).trim()

  assert.equal(publishBranch, 'feat/target')
  assert.equal(publishTip, targetTip)
})

test('ensureReviewPublishWorktree works when the review branch is checked out in the main clone', async (t) => {
  let fixture: Fixture | undefined
  t.after(async () => {
    await fixture?.cleanup()
  })

  fixture = await createFixtureRepo()
  const { repoPath } = fixture

  await git(repoPath, ['checkout', '--quiet', '-b', 'feat/review'])
  await writeFile(`${repoPath}/review.txt`, 'review\n', 'utf8')
  await git(repoPath, ['add', 'review.txt'])
  await git(repoPath, ['commit', '--quiet', '-m', 'Review seed'])

  const publishPath = await ensureReviewPublishWorktree(repoPath, 'feat/review')
  const publishHead = (await git(publishPath, ['rev-parse', 'HEAD'])).trim()
  const reviewTip = (await git(repoPath, ['rev-parse', 'feat/review'])).trim()

  assert.equal(publishHead, reviewTip)
})

test('resolveReviewBranchGitCwd and cherry-pick use a sibling worktree that already has the review branch', async (t) => {
  let fixture: Fixture | undefined
  t.after(async () => {
    await fixture?.cleanup()
  })

  fixture = await createFixtureRepo()
  const { repoPath } = fixture

  await git(repoPath, ['checkout', '--quiet', '-b', 'feat/review'])
  await writeFile(`${repoPath}/review.txt`, 'review\n', 'utf8')
  await git(repoPath, ['add', 'review.txt'])
  await git(repoPath, ['commit', '--quiet', '-m', 'Review seed'])
  await git(repoPath, ['checkout', '--quiet', '-b', 'feat/working'])

  const siblingPath = path.join(repoPath, 'sibling-review')
  await git(repoPath, ['worktree', 'add', siblingPath, 'feat/review'])

  const resolved = await resolveReviewBranchGitCwd(repoPath, 'feat/review')
  assert.equal(realpathSync(resolved), realpathSync(siblingPath))

  await git(repoPath, ['checkout', '--quiet', '-b', 'branch-review/auto-apply', 'feat/review'])
  const pickSha = await commitOnBranch(repoPath, 'branch-review/auto-apply', 'sibling fix\n')
  await git(repoPath, ['checkout', '--quiet', 'feat/working'])

  const reviewTipBefore = (await git(repoPath, ['rev-parse', 'feat/review'])).trim()
  const reviewCommitSha = await cherryPickOntoReviewBranch(repoPath, 'feat/review', pickSha)
  const reviewTipAfter = (await git(repoPath, ['rev-parse', 'feat/review'])).trim()
  const siblingHead = (await git(siblingPath, ['rev-parse', 'HEAD'])).trim()

  assert.notEqual(reviewTipBefore, reviewTipAfter)
  assert.equal(reviewTipAfter, reviewCommitSha)
  assert.equal(siblingHead, reviewCommitSha)

  const publishPath = await ensureReviewPublishWorktree(repoPath, 'feat/review')
  const publishAbbrev = (await git(publishPath, ['rev-parse', '--abbrev-ref', 'HEAD'])).trim()
  assert.equal(publishAbbrev, 'HEAD')
})