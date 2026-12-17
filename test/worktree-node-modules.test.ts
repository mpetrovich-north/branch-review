import assert from 'node:assert/strict'
import { realpathSync } from 'node:fs'
import { chmod, lstat, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, test } from 'node:test'
import {
  applyWorktreeHasLocalChanges,
  ensureApplyWorktree,
  linkWorktreeNodeModules,
} from '../server/apply/worktree.js'
import { createFixtureRepo, git, type Fixture } from './helpers.ts'

describe('ensureApplyWorktree node_modules linking', () => {
  test('when main repo has root and nested node_modules then ensureApplyWorktree symlinks both and keeps git status clean', async (t) => {
    const fixture = await buildRepoWithSubproject()
    t.after(async () => {
      await fixture.cleanup()
    })
    const rootBin = path.join(fixture.repoPath, 'node_modules', '.bin', 'root-tool')
    const appPrettier = path.join(
      fixture.repoPath,
      'frontend',
      'app',
      'node_modules',
      '.bin',
      'prettier',
    )
    await writeExecutable(rootBin, '#!/bin/sh\nexit 0\n')
    await writeExecutable(appPrettier, '#!/bin/sh\nexit 0\n')

    const worktreePath = await ensureApplyWorktree(fixture.repoPath, 'feat/sum')

    const wtRootModules = path.join(worktreePath, 'node_modules')
    const wtAppModules = path.join(worktreePath, 'frontend', 'app', 'node_modules')
    const rootStats = await lstat(wtRootModules)
    const appStats = await lstat(wtAppModules)
    const mainRootModules = realpathSync(path.join(fixture.repoPath, 'node_modules'))
    const mainAppModules = realpathSync(path.join(fixture.repoPath, 'frontend', 'app', 'node_modules'))
    const linkedRootModules = realpathSync(wtRootModules)
    const linkedAppModules = realpathSync(wtAppModules)
    const hasLocalChanges = await applyWorktreeHasLocalChanges(worktreePath)
    assert.equal(rootStats.isSymbolicLink(), true)
    assert.equal(appStats.isSymbolicLink(), true)
    assert.equal(linkedRootModules, mainRootModules)
    assert.equal(linkedAppModules, mainAppModules)
    assert.equal(hasLocalChanges, false)
  })

  test('when main repo has node_modules in skipped or missing parent folders then linkWorktreeNodeModules skips them', async (t) => {
    const fixture = await buildRepoWithSubproject()
    t.after(async () => {
      await fixture.cleanup()
    })
    const branchReviewModules = path.join(fixture.repoPath, '.branch-review', 'extra', 'node_modules')
    const gitExtraModules = path.join(fixture.repoPath, '.git', 'extra', 'node_modules')
    const untrackedParentModules = path.join(fixture.repoPath, 'only-in-main', 'node_modules')
    const nestedInnerModules = path.join(fixture.repoPath, 'node_modules', 'pkg', 'node_modules')
    await mkdir(branchReviewModules, { recursive: true })
    await mkdir(gitExtraModules, { recursive: true })
    await mkdir(untrackedParentModules, { recursive: true })
    await mkdir(nestedInnerModules, { recursive: true })

    const worktreePath = await ensureApplyWorktree(fixture.repoPath, 'feat/sum')
    const linked = await linkWorktreeNodeModules(fixture.repoPath, worktreePath)

    const skippedParentTarget = path.join(worktreePath, 'only-in-main', 'node_modules')
    const skippedParentExists = await pathExists(skippedParentTarget)
    assert.deepEqual(linked, ['node_modules'])
    assert.equal(skippedParentExists, false)
  })

  test('when worktree already has a real node_modules directory then linkWorktreeNodeModules does not clobber it', async (t) => {
    const fixture = await buildRepoWithSubproject()
    t.after(async () => {
      await fixture.cleanup()
    })
    const worktreePath = await ensureApplyWorktree(fixture.repoPath, 'feat/sum')
    const mainAppModules = path.join(fixture.repoPath, 'frontend', 'app', 'node_modules')
    const wtAppModules = path.join(worktreePath, 'frontend', 'app', 'node_modules')
    await mkdir(mainAppModules, { recursive: true })
    await writeFile(path.join(mainAppModules, 'from-main.txt'), 'main\n', 'utf8')
    await mkdir(wtAppModules, { recursive: true })
    await writeFile(path.join(wtAppModules, 'from-worktree.txt'), 'local\n', 'utf8')

    const linked = await linkWorktreeNodeModules(fixture.repoPath, worktreePath)

    const wtStats = await lstat(wtAppModules)
    const localMarker = await readFile(path.join(wtAppModules, 'from-worktree.txt'), 'utf8')
    assert.deepEqual(linked, [])
    assert.equal(wtStats.isSymbolicLink(), false)
    assert.equal(localMarker, 'local\n')
  })

  test('when an existing apply worktree is reused after node_modules is installed then ensureApplyWorktree links it', async (t) => {
    const fixture = await buildRepoWithSubproject()
    t.after(async () => {
      await fixture.cleanup()
    })
    const firstPath = await ensureApplyWorktree(fixture.repoPath, 'feat/sum')
    const mainAppEslint = path.join(
      fixture.repoPath,
      'frontend',
      'app',
      'node_modules',
      '.bin',
      'eslint',
    )
    await writeExecutable(mainAppEslint, '#!/bin/sh\nexit 0\n')

    const reusedPath = await ensureApplyWorktree(fixture.repoPath, 'feat/sum')

    const wtAppModules = path.join(reusedPath, 'frontend', 'app', 'node_modules')
    const wtStats = await lstat(wtAppModules)
    const hasLocalChanges = await applyWorktreeHasLocalChanges(reusedPath)
    assert.equal(reusedPath, firstPath)
    assert.equal(wtStats.isSymbolicLink(), true)
    assert.equal(hasLocalChanges, false)
  })

  test('when worktree is removed then main repo node_modules stays intact', async (t) => {
    const fixture = await buildRepoWithSubproject()
    t.after(async () => {
      await fixture.cleanup()
    })
    const markerPath = path.join(fixture.repoPath, 'frontend', 'app', 'node_modules', 'marker.txt')
    await mkdir(path.dirname(markerPath), { recursive: true })
    await writeFile(markerPath, 'keep-me\n', 'utf8')
    const worktreePath = await ensureApplyWorktree(fixture.repoPath, 'feat/sum')

    await git(fixture.repoPath, ['worktree', 'remove', '--force', worktreePath])

    const markerAfterGitRemove = await readFile(markerPath, 'utf8')
    assert.equal(markerAfterGitRemove, 'keep-me\n')
  })

  test('when worktree folder is deleted with rm then main repo node_modules stays intact', async (t) => {
    const fixture = await buildRepoWithSubproject()
    t.after(async () => {
      await fixture.cleanup()
    })
    const markerPath = path.join(fixture.repoPath, 'frontend', 'app', 'node_modules', 'marker.txt')
    await mkdir(path.dirname(markerPath), { recursive: true })
    await writeFile(markerPath, 'keep-me\n', 'utf8')
    const worktreePath = await ensureApplyWorktree(fixture.repoPath, 'feat/sum')

    await rm(worktreePath, { recursive: true, force: true })

    const markerAfterRm = await readFile(markerPath, 'utf8')
    assert.equal(markerAfterRm, 'keep-me\n')
  })

  test('when a pre-commit hook runs a worktree node_modules binary then git commit succeeds without committing the symlink', async (t) => {
    const fixture = await buildRepoWithSubproject()
    t.after(async () => {
      await fixture.cleanup()
    })
    const appPrettier = path.join(
      fixture.repoPath,
      'frontend',
      'app',
      'node_modules',
      '.bin',
      'prettier',
    )
    await writeExecutable(appPrettier, '#!/bin/sh\nexit 0\n')
    const hookPath = path.join(fixture.repoPath, '.git', 'hooks', 'pre-commit')
    const hookBody = [
      '#!/bin/sh',
      'TOPLEVEL=$(git rev-parse --show-toplevel)',
      '"$TOPLEVEL/frontend/app/node_modules/.bin/prettier" --version',
      '',
    ].join('\n')
    await writeExecutable(hookPath, hookBody)
    const worktreePath = await ensureApplyWorktree(fixture.repoPath, 'feat/sum')
    const editedFile = path.join(worktreePath, 'frontend', 'app', 'index.js')
    await writeFile(editedFile, 'export const answer = 42\n', 'utf8')

    await git(worktreePath, ['add', '-A'])
    await git(worktreePath, ['commit', '--quiet', '-m', 'Update index'])

    const committedFilesRaw = await git(worktreePath, ['show', '--name-only', '--format=', 'HEAD'])
    const committedFiles = committedFilesRaw.trim().split('\n')
    assert.deepEqual(committedFiles, ['frontend/app/index.js'])
  })
})

async function buildRepoWithSubproject(): Promise<Fixture> {
  const fixture = await createFixtureRepo()
  const gitignorePath = path.join(fixture.repoPath, '.gitignore')
  const appIndexPath = path.join(fixture.repoPath, 'frontend', 'app', 'index.js')
  await writeFile(gitignorePath, 'node_modules/\n**/node_modules/\n', 'utf8')
  await mkdir(path.dirname(appIndexPath), { recursive: true })
  await writeFile(appIndexPath, 'export const answer = 1\n', 'utf8')
  await git(fixture.repoPath, ['add', '-A'])
  await git(fixture.repoPath, ['commit', '--quiet', '-m', 'Add frontend app and gitignore'])
  return fixture
}

async function writeExecutable(filePath: string, body: string): Promise<void> {
  const parentDir = path.dirname(filePath)
  await mkdir(parentDir, { recursive: true })
  await writeFile(filePath, body, 'utf8')
  await chmod(filePath, 0o755)
}

async function pathExists(targetPath: string): Promise<boolean> {
  try {
    await lstat(targetPath)
    return true
  } catch {
    return false
  }
}
