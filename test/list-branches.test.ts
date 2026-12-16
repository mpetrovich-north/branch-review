import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { branchExists, listBranches } from '../server/git.js'
import { createFixtureRepo, git } from './helpers.ts'

describe('listBranches', () => {
  it('when remotes is none then only local branches are listed', async (t) => {
    const fixture = await createFixtureRepo()
    t.after(() => fixture.cleanup())
    const { repoPath } = fixture
    await setUserEmail(repoPath, 'me@example.com')
    await addRemoteBranch(repoPath, 'origin/main', 'me@example.com')

    const branches = await listBranches(repoPath, 'none')

    assert.deepEqual(branches.local, ['feat/sum', 'main'])
    assert.deepEqual(branches.remote, [])
  })

  it('when remotes is mine then only remote branches authored by the user email are listed', async (t) => {
    const fixture = await createFixtureRepo()
    t.after(() => fixture.cleanup())
    const { repoPath } = fixture
    await setUserEmail(repoPath, 'me@example.com')
    await addRemoteBranch(repoPath, 'origin/mine', 'me@example.com')
    await addRemoteBranch(repoPath, 'origin/theirs', 'other@example.com')

    const branches = await listBranches(repoPath, 'mine')

    assert.deepEqual(branches.remote, ['origin/mine'])
  })

  it('when the author email differs only by case then the remote branch is listed', async (t) => {
    const fixture = await createFixtureRepo()
    t.after(() => fixture.cleanup())
    const { repoPath } = fixture
    await setUserEmail(repoPath, 'Me@Example.com')
    await addRemoteBranch(repoPath, 'origin/mine', 'me@example.com')

    const branches = await listBranches(repoPath, 'mine')

    assert.deepEqual(branches.remote, ['origin/mine'])
  })

  it('when the user has no email then remote branches with the same author name are listed', async (t) => {
    const fixture = await createFixtureRepo()
    t.after(() => fixture.cleanup())
    const { repoPath } = fixture
    await git(repoPath, ['config', 'user.name', 'Fixture'])
    await setUserEmail(repoPath, '')
    await addRemoteBranch(repoPath, 'origin/mine', 'other@example.com')
    await addRemoteBranch(repoPath, 'origin/theirs', 'other@example.com', 'Someone Else')

    const branches = await listBranches(repoPath, 'mine')

    assert.deepEqual(branches.remote, ['origin/mine'])
  })

  it('when a kept remote branch is authored by someone else then it is listed', async (t) => {
    const fixture = await createFixtureRepo()
    t.after(() => fixture.cleanup())
    const { repoPath } = fixture
    await setUserEmail(repoPath, 'me@example.com')
    await addRemoteBranch(repoPath, 'origin/theirs', 'other@example.com')
    await addRemoteBranch(repoPath, 'origin/other', 'other@example.com')

    const branches = await listBranches(repoPath, 'mine', ['origin/theirs'])

    assert.deepEqual(branches.remote, ['origin/theirs'])
  })

  it('when origin main is authored by someone else then it is still listed first', async (t) => {
    const fixture = await createFixtureRepo()
    t.after(() => fixture.cleanup())
    const { repoPath } = fixture
    await setUserEmail(repoPath, 'me@example.com')
    await addRemoteBranch(repoPath, 'origin/a-mine', 'me@example.com')
    await addRemoteBranch(repoPath, 'origin/main', 'other@example.com')

    const branches = await listBranches(repoPath, 'mine')

    assert.deepEqual(branches.remote, ['origin/main', 'origin/a-mine'])
  })

  it('when origin HEAD points to another branch then that branch is listed first', async (t) => {
    const fixture = await createFixtureRepo()
    t.after(() => fixture.cleanup())
    const { repoPath } = fixture
    await setUserEmail(repoPath, 'me@example.com')
    await addRemoteBranch(repoPath, 'origin/develop', 'other@example.com')
    await addRemoteBranch(repoPath, 'origin/main', 'other@example.com')
    await addRemoteBranch(repoPath, 'origin/a-mine', 'me@example.com')
    await git(repoPath, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop'])

    const branches = await listBranches(repoPath, 'mine')

    assert.deepEqual(branches.remote, ['origin/develop', 'origin/a-mine'])
  })

  it('when there is no origin main but origin master then origin master is listed', async (t) => {
    const fixture = await createFixtureRepo()
    t.after(() => fixture.cleanup())
    const { repoPath } = fixture
    await setUserEmail(repoPath, 'me@example.com')
    await addRemoteBranch(repoPath, 'origin/master', 'other@example.com')

    const branches = await listBranches(repoPath, 'mine')

    assert.deepEqual(branches.remote, ['origin/master'])
  })

  it('when remotes is all then every remote branch except origin HEAD is listed with origin main first', async (t) => {
    const fixture = await createFixtureRepo()
    t.after(() => fixture.cleanup())
    const { repoPath } = fixture
    await setUserEmail(repoPath, 'me@example.com')
    await addRemoteBranch(repoPath, 'origin/theirs', 'other@example.com')
    await addRemoteBranch(repoPath, 'origin/main', 'other@example.com')
    await addRemoteBranch(repoPath, 'origin/mine', 'me@example.com')
    await git(repoPath, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'])

    const branches = await listBranches(repoPath, 'all')

    assert.deepEqual(branches.remote, ['origin/main', 'origin/mine', 'origin/theirs'])
  })

  it('when a remote branch is internal to branch review then it is not listed', async (t) => {
    const fixture = await createFixtureRepo()
    t.after(() => fixture.cleanup())
    const { repoPath } = fixture
    await addRemoteBranch(repoPath, 'origin/branch-review/worktree', 'other@example.com')

    const branches = await listBranches(repoPath, 'all')

    assert.deepEqual(branches.remote, [])
  })
})

describe('branchExists', () => {
  it('when the name is a full remote branch name then it exists', async (t) => {
    const fixture = await createFixtureRepo()
    t.after(() => fixture.cleanup())
    const { repoPath } = fixture
    await addRemoteBranch(repoPath, 'origin/mine', 'me@example.com')

    const exists = await branchExists(repoPath, 'origin/mine')

    assert.equal(exists, true)
  })

  it('when the name is a remote branch without the origin prefix then it exists', async (t) => {
    const fixture = await createFixtureRepo()
    t.after(() => fixture.cleanup())
    const { repoPath } = fixture
    await addRemoteBranch(repoPath, 'origin/mine', 'me@example.com')

    const exists = await branchExists(repoPath, 'mine')

    assert.equal(exists, true)
  })
})

async function setUserEmail(repoPath: string, email: string): Promise<void> {
  await git(repoPath, ['config', 'user.email', email])
}

async function addRemoteBranch(
  repoPath: string,
  name: string,
  authorEmail: string,
  authorName = 'Fixture',
): Promise<void> {
  const sha = (
    await git(repoPath, [
      '-c',
      `user.email=${authorEmail}`,
      '-c',
      `user.name=${authorName}`,
      'commit-tree',
      'HEAD^{tree}',
      '-p',
      'HEAD',
      '-m',
      `Commit for ${name}`,
    ])
  ).trim()
  await git(repoPath, ['update-ref', `refs/remotes/${name}`, sha])
}
