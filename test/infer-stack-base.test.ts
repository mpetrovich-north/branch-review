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