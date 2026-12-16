import assert from 'node:assert/strict'
import { writeFile } from 'node:fs/promises'
import { describe, it } from 'node:test'
import { listCommitsNotInBase } from '../server/git.js'
import { createFixtureRepo, git } from './helpers.ts'

describe('listCommitsNotInBase', () => {
  it('when a commit changes two files then fileCount is 2', async (t) => {
    const fixture = await createFixtureRepo()
    t.after(() => fixture.cleanup())

    const commits = await listCommitsNotInBase(fixture.repoPath, 'main', 'feat/sum')

    assert.equal(commits.length, 1)
    assert.equal(commits[0]!.fileCount, 2)
  })

  it('when a commit is a merge then fileCount is 0', async (t) => {
    const fixture = await createFixtureRepo()
    t.after(() => fixture.cleanup())
    const { repoPath } = fixture
    await git(repoPath, ['checkout', '--quiet', '-b', 'feat/other', 'main'])
    await writeFile(`${repoPath}/other.js`, 'export const OTHER = 1\n', 'utf8')
    await git(repoPath, ['add', 'other.js'])
    await git(repoPath, ['commit', '--quiet', '-m', 'Add other'])
    await git(repoPath, ['checkout', '--quiet', 'feat/sum'])
    await git(repoPath, ['merge', '--quiet', '--no-ff', '-m', 'Merge other', 'feat/other'])

    const commits = await listCommitsNotInBase(repoPath, 'main', 'feat/sum')

    const merge = commits.find((commit) => commit.isMerge)
    assert.equal(merge!.fileCount, 0)
  })
})
