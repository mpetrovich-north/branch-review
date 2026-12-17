import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { test } from 'node:test'
import { inferStackBaseBranch } from '../server/git.js'
import { git, type Fixture, createFixtureRepo } from './helpers.ts'

test('inferStackBaseBranch ignores branch-review/auto-apply as a stacked parent', async (t) => {
  let fixture: Fixture | undefined
  t.after(async () => {
    await fixture?.cleanup()
  })

  fixture = await createFixtureRepo()
  const { repoPath } = fixture

  await git(repoPath, ['checkout', '--quiet', '-b', 'feat/stack-parent'])
  await writeFile(`${repoPath}/base.txt`, 'parent\n', 'utf8')
  await git(repoPath, ['add', 'base.txt'])
  await git(repoPath, ['commit', '--quiet', '-m', 'Parent'])

  await git(repoPath, ['checkout', '--quiet', '-b', 'feat/review', 'feat/stack-parent'])
  await writeFile(`${repoPath}/review.txt`, 'review\n', 'utf8')
  await git(repoPath, ['add', 'review.txt'])
  await git(repoPath, ['commit', '--quiet', '-m', 'Review tip'])

  await git(repoPath, ['branch', 'branch-review/auto-apply', 'feat/stack-parent'])

  const suggestion = await inferStackBaseBranch(repoPath, 'feat/review')
  assert.ok(suggestion)
  assert.equal(suggestion.baseBranch, 'feat/stack-parent')
})
test('inferStackBaseBranch when the upstream branch diverged from the review branch then suggests the default branch', async (t) => {
  let fixture: Fixture | undefined
  t.after(async () => {
    await fixture?.cleanup()
  })

  fixture = await createFixtureRepo()
  const { repoPath } = fixture
  await commitOnNewBranch(repoPath, 'feat/old-parent', 'main', 'old-parent.txt')
  await git(repoPath, ['branch', '--set-upstream-to=feat/old-parent', 'feat/sum'])

  const suggestion = await inferStackBaseBranch(repoPath, 'feat/sum')

  assert.ok(suggestion)
  assert.equal(suggestion.baseBranch, 'main')
  assert.equal(suggestion.kind, 'default')
})

test('inferStackBaseBranch when the upstream branch is an ancestor of the review branch then suggests the upstream branch', async (t) => {
  let fixture: Fixture | undefined
  t.after(async () => {
    await fixture?.cleanup()
  })

  fixture = await createFixtureRepo()
  const { repoPath } = fixture
  await git(repoPath, ['branch', 'feat/parent', 'main'])
  await git(repoPath, ['branch', '--set-upstream-to=feat/parent', 'feat/sum'])

  const suggestion = await inferStackBaseBranch(repoPath, 'feat/sum')

  assert.ok(suggestion)
  assert.equal(suggestion.baseBranch, 'feat/parent')
  assert.equal(suggestion.kind, 'upstream')
})

test('inferStackBaseBranch when stacked on multiple parents then suggests the nearest parent', async (t) => {
  let fixture: Fixture | undefined
  t.after(async () => {
    await fixture?.cleanup()
  })

  fixture = await createFixtureRepo()
  const { repoPath } = fixture
  await commitOnNewBranch(repoPath, 'feat/parent-1', 'main', 'parent-1.txt')
  await commitOnNewBranch(repoPath, 'feat/parent-2', 'feat/parent-1', 'parent-2.txt')
  await commitOnNewBranch(repoPath, 'feat/child', 'feat/parent-2', 'child.txt')

  const suggestion = await inferStackBaseBranch(repoPath, 'feat/child')

  assert.ok(suggestion)
  assert.equal(suggestion.baseBranch, 'feat/parent-2')
  assert.equal(suggestion.kind, 'stack')
})

test('inferStackBaseBranch when main moved ahead of a stacked branch then still suggests the stacked parent', async (t) => {
  let fixture: Fixture | undefined
  t.after(async () => {
    await fixture?.cleanup()
  })

  fixture = await createFixtureRepo()
  const { repoPath } = fixture
  await commitOnNewBranch(repoPath, 'feat/parent', 'main', 'parent.txt')
  await commitOnNewBranch(repoPath, 'feat/child', 'feat/parent', 'child.txt')
  await git(repoPath, ['checkout', '--quiet', 'main'])
  await writeFile(`${repoPath}/main-advance.txt`, 'main\n', 'utf8')
  await git(repoPath, ['add', 'main-advance.txt'])
  await git(repoPath, ['commit', '--quiet', '-m', 'Advance main'])

  const suggestion = await inferStackBaseBranch(repoPath, 'feat/child')

  assert.ok(suggestion)
  assert.equal(suggestion.baseBranch, 'feat/parent')
  assert.equal(suggestion.kind, 'stack')
})

async function commitOnNewBranch(
  repoPath: string,
  branch: string,
  from: string,
  fileName: string,
): Promise<void> {
  await git(repoPath, ['checkout', '--quiet', '-b', branch, from])
  await writeFile(`${repoPath}/${fileName}`, `${branch}\n`, 'utf8')
  await git(repoPath, ['add', fileName])
  await git(repoPath, ['commit', '--quiet', '-m', `Commit on ${branch}`])
  await git(repoPath, ['checkout', '--quiet', 'feat/sum'])
}
