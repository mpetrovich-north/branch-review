import { realpathSync } from 'node:fs'
import {
  access,
  appendFile,
  lstat,
  mkdir,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
} from 'node:fs/promises'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { getRepoRoot } from '../git.js'

const execFileAsync = promisify(execFile)

const WORKTREE_DIR = 'auto-apply'
const REVIEW_PUBLISH_DIR = 'review-publish'
const PLAN_WORKTREE_DIR = 'plan'
const PLAN_BRANCH = 'branch-review/plan'
const NODE_MODULES_DIR = 'node_modules'

const SKIPPED_SCAN_DIRS = new Set([
  '.git',
  '.branch-review',
  '.venv',
  'venv',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.next',
  '.svelte-kit',
  '.turbo',
  '.cache',
  'dist',
  'build',
  'coverage',
  'target',
  '.terraform',
])

/** Path where the agent edits without touching the user's main checkout. */
export function applyWorktreePath(repoPath: string): string {
  return path.join(repoPath, '.branch-review', 'worktrees', WORKTREE_DIR)
}

async function worktreeRegistered(repoPath: string, worktreePath: string): Promise<boolean> {
  const { stdout } = await execFileAsync('git', ['worktree', 'list', '--porcelain'], {
    cwd: repoPath,
  })
  return stdout.includes(worktreePath)
}

/**
 * Ensures an isolated worktree checked out to `reviewBranch` for agent edits.
 * Creates `branch-review/auto-apply` when missing.
 */
export async function ensureApplyWorktree(repoPath: string, reviewBranch: string): Promise<string> {
  const root = await getRepoRoot(repoPath)
  const worktreePath = applyWorktreePath(root)

  let exists = false
  try {
    await access(worktreePath)
    exists = true
  } catch {
    exists = false
  }

  if (exists && (await worktreeRegistered(root, worktreePath))) {
    await linkWorktreeNodeModules(root, worktreePath)
    return worktreePath
  }

  await execFileAsync('git', ['worktree', 'add', '-B', 'branch-review/auto-apply', worktreePath, reviewBranch], {
    cwd: root,
  })
  await linkWorktreeNodeModules(root, worktreePath)

  return worktreePath
}

const APPLY_WORKTREE_BRANCH = 'branch-review/auto-apply'

/**
 * Realigns the agent apply worktree with `reviewBranch` while keeping it on
 * `branch-review/auto-apply` (that branch must not be checked out elsewhere).
 */
export async function syncApplyWorktreeToReviewBranch(
  worktreePath: string,
  reviewBranch: string,
): Promise<void> {
  const current = await currentBranch(worktreePath)
  if (current !== APPLY_WORKTREE_BRANCH) {
    await execFileAsync('git', ['checkout', APPLY_WORKTREE_BRANCH], { cwd: worktreePath })
  }
  await execFileAsync('git', ['reset', '--hard', reviewBranch], { cwd: worktreePath })
}

/** True when the apply worktree has unstaged, staged, or untracked edits. */
export async function applyWorktreeHasLocalChanges(worktreePath: string): Promise<boolean> {
  const { stdout } = await execFileAsync('git', ['status', '--porcelain'], { cwd: worktreePath })
  return stdout.trim() !== ''
}

/**
 * Absolute path of the worktree that currently has `branch` checked out, or null.
 * Detached HEADs do not count.
 */
export async function findWorktreeCheckingOutBranch(
  repoPath: string,
  branch: string,
): Promise<string | null> {
  const { stdout } = await execFileAsync('git', ['worktree', 'list', '--porcelain'], {
    cwd: repoPath,
  })
  const want = `branch refs/heads/${branch}`
  let currentPath: string | null = null
  for (const line of stdout.split('\n')) {
    if (line.startsWith('worktree ')) {
      currentPath = line.slice('worktree '.length)
      continue
    }
    if (line === want && currentPath) {
      return currentPath
    }
    if (line === '') {
      currentPath = null
    }
  }
  return null
}

/** True when some worktree other than `exceptPath` has `branch` checked out. */
async function reviewBranchLockedElsewhere(
  root: string,
  branch: string,
  exceptPath?: string,
): Promise<boolean> {
  const lockedPath = await findWorktreeCheckingOutBranch(root, branch)
  if (!lockedPath) {
    return false
  }
  if (!exceptPath) {
    return true
  }
  return !sameRepoPath(lockedPath, exceptPath)
}

function sameRepoPath(a: string, b: string): boolean {
  try {
    return realpathSync(a) === realpathSync(b)
  } catch {
    return path.resolve(a) === path.resolve(b)
  }
}

export async function syncWorktreeToBranch(
  worktreePath: string,
  branch: string,
  repoRoot?: string,
): Promise<void> {
  // Server-owned worktrees: drop local edits before checkout (user clone is unaffected).
  await execFileAsync('git', ['reset', '--hard'], { cwd: worktreePath })
  await execFileAsync('git', ['clean', '-fd'], { cwd: worktreePath })
  const useDetached = repoRoot
    ? await reviewBranchLockedElsewhere(repoRoot, branch, worktreePath)
    : false
  if (useDetached) {
    await execFileAsync('git', ['checkout', '--detach', branch], { cwd: worktreePath })
  } else {
    const current = await currentBranch(worktreePath)
    if (current !== branch) {
      await execFileAsync('git', ['checkout', branch], { cwd: worktreePath })
    }
  }
  await execFileAsync('git', ['reset', '--hard', branch], { cwd: worktreePath })
}

/** After git work on a detached publish worktree, move the named branch to HEAD. */
export async function publishDetachedBranchRef(worktreePath: string, branch: string): Promise<void> {
  const current = await currentBranch(worktreePath)
  if (current === 'HEAD') {
    await execFileAsync('git', ['branch', '-f', branch, 'HEAD'], { cwd: worktreePath })
  }
}

export function reviewPublishWorktreePath(repoPath: string): string {
  return path.join(repoPath, '.branch-review', 'worktrees', REVIEW_PUBLISH_DIR)
}

async function currentBranch(cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], { cwd })
  return stdout.trim()
}

/**
 * Worktree to advance `reviewBranch` with cherry-picks without changing the user's checkout.
 */
export async function ensureReviewPublishWorktree(
  repoPath: string,
  reviewBranch: string,
): Promise<string> {
  const root = await getRepoRoot(repoPath)
  const worktreePath = reviewPublishWorktreePath(root)

  let exists = false
  try {
    await access(worktreePath)
    exists = true
  } catch {
    exists = false
  }

  if (exists && (await worktreeRegistered(root, worktreePath))) {
    await syncWorktreeToBranch(worktreePath, reviewBranch, root)
    return worktreePath
  }

  const lockedElsewhere = await reviewBranchLockedElsewhere(root, reviewBranch, worktreePath)
  const addArgs = lockedElsewhere
    ? (['worktree', 'add', '--detach', worktreePath, reviewBranch] as const)
    : (['worktree', 'add', worktreePath, reviewBranch] as const)
  await execFileAsync('git', [...addArgs], { cwd: root })

  return worktreePath
}

/**
 * Directory where git ops should advance `reviewBranch`.
 * Prefers the worktree that already has that branch checked out (main or sibling)
 * so Git does not refuse a second checkout. Falls back to the publish worktree.
 */
export async function resolveReviewBranchGitCwd(root: string, reviewBranch: string): Promise<string> {
  const lockedPath = await findWorktreeCheckingOutBranch(root, reviewBranch)
  if (lockedPath) {
    return lockedPath
  }
  return ensureReviewPublishWorktree(root, reviewBranch)
}

/** True when `cwd` is the server-owned review-publish worktree (safe to hard-reset). */
export function isReviewPublishGitCwd(root: string, cwd: string): boolean {
  return sameRepoPath(cwd, reviewPublishWorktreePath(root))
}

/**
 * Cherry-picks `commitSha` onto `reviewBranch`, using a hidden worktree when that branch is
 * not checked out in any existing worktree. Returns null when the commit's changes are already
 * present on `reviewBranch` and the empty cherry-pick is skipped.
 */
export async function cherryPickOntoReviewBranch(
  repoPath: string,
  reviewBranch: string,
  commitSha: string,
): Promise<string | null> {
  const root = await getRepoRoot(repoPath)
  const cwd = await resolveReviewBranchGitCwd(root, reviewBranch)
  if (isReviewPublishGitCwd(root, cwd)) {
    await syncWorktreeToBranch(cwd, reviewBranch, root)
  }

  try {
    await execFileAsync('git', ['cherry-pick', commitSha], { cwd })
  } catch (error) {
    const empty = await isEmptyCherryPick(cwd, error)
    if (empty) {
      try {
        await execFileAsync('git', ['cherry-pick', '--skip'], { cwd })
        return null
      } catch (skipError) {
        await execFileAsync('git', ['cherry-pick', '--abort'], { cwd }).catch(() => {})
        throw skipError
      }
    }
    await execFileAsync('git', ['cherry-pick', '--abort'], { cwd }).catch(() => {})
    throw error
  }

  if (isReviewPublishGitCwd(root, cwd)) {
    await publishDetachedBranchRef(cwd, reviewBranch)
  }

  const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd })
  const headSha = stdout.trim()
  return headSha
}

async function isEmptyCherryPick(cwd: string, error: unknown): Promise<boolean> {
  const output = extractExecErrorText(error)
  const reportsEmpty =
    /the previous cherry-pick is now empty/i.test(output) ||
    /nothing to commit/i.test(output)
  if (!reportsEmpty) {
    return false
  }

  const hasConflicts = await hasUnmergedPaths(cwd)
  if (hasConflicts) {
    return false
  }

  const hasStaged = await hasStagedDiff(cwd)
  return !hasStaged
}

function extractExecErrorText(error: unknown): string {
  if (!error || typeof error !== 'object') {
    return String(error)
  }
  const parts: string[] = []
  const record = error as { message?: unknown; stdout?: unknown; stderr?: unknown }
  if (typeof record.message === 'string') {
    parts.push(record.message)
  }
  if (typeof record.stdout === 'string') {
    parts.push(record.stdout)
  }
  if (typeof record.stderr === 'string') {
    parts.push(record.stderr)
  }
  const joined = parts.join('\n')
  return joined
}

async function hasUnmergedPaths(cwd: string): Promise<boolean> {
  const { stdout } = await execFileAsync(
    'git',
    ['diff', '--name-only', '--diff-filter=U'],
    { cwd },
  )
  const hasAny = stdout.trim() !== ''
  return hasAny
}

async function hasStagedDiff(cwd: string): Promise<boolean> {
  try {
    await execFileAsync('git', ['diff', '--cached', '--quiet'], { cwd })
    return false
  } catch {
    return true
  }
}
/** Path of the scratch worktree where Apply comments may rewrite history. */
export function planWorktreePath(repoPath: string): string {
  return path.join(repoPath, '.branch-review', 'worktrees', PLAN_WORKTREE_DIR)
}

/**
 * Gives Apply comments a clean scratch worktree on `branch-review/plan`, reset to
 * the tip of `reviewBranch`. The agent may rewrite history here. The review branch
 * does not move until the server checks the result and publishes it.
 */
export async function ensurePlanWorktree(repoPath: string, reviewBranch: string): Promise<string> {
  const root = await getRepoRoot(repoPath)
  const worktreePath = planWorktreePath(root)

  let exists = false
  try {
    await access(worktreePath)
    exists = true
  } catch {
    exists = false
  }

  if (exists && (await worktreeRegistered(root, worktreePath))) {
    for (const abort of [
      ['rebase', '--abort'],
      ['cherry-pick', '--abort'],
      ['merge', '--abort'],
    ]) {
      await execFileAsync('git', abort, { cwd: worktreePath }).catch(() => {})
    }
    await execFileAsync('git', ['reset', '--hard'], { cwd: worktreePath })
    await execFileAsync('git', ['clean', '-fd'], { cwd: worktreePath })
    await execFileAsync('git', ['checkout', '-B', PLAN_BRANCH, reviewBranch], { cwd: worktreePath })
    await execFileAsync('git', ['reset', '--hard', reviewBranch], { cwd: worktreePath })
    await linkWorktreeNodeModules(root, worktreePath)
    return worktreePath
  }

  if (exists) {
    await rm(worktreePath, { recursive: true, force: true })
  }
  await execFileAsync('git', ['worktree', 'prune'], { cwd: root })
  await execFileAsync('git', ['worktree', 'add', '-B', PLAN_BRANCH, worktreePath, reviewBranch], {
    cwd: root,
  })
  await linkWorktreeNodeModules(root, worktreePath)
  return worktreePath
}

type TargetPathKind = 'missing' | 'linked' | 'occupied'

/**
 * Symlinks existing `node_modules` directories from `repoRoot` into `worktreePath`
 * so pre-commit hooks and repo-local tools find installed packages without copying them.
 * Keeps `git status` clean by excluding linked symlinks that `.gitignore` does not match.
 */
export async function linkWorktreeNodeModules(
  repoRoot: string,
  worktreePath: string,
): Promise<string[]> {
  const relativeDirs = await findNodeModulesDirs(repoRoot)
  if (relativeDirs.length === 0) {
    return []
  }

  const linkedPaths: string[] = []
  for (const relativePath of relativeDirs) {
    const segments = relativePath.split('/')
    const sourcePath = path.join(repoRoot, ...segments)
    const targetPath = path.join(worktreePath, ...segments)
    const targetParent = path.dirname(targetPath)

    const parentExists = await isExistingDirectory(targetParent)
    if (!parentExists) {
      continue
    }

    const kind = await inspectTargetPath(targetPath, sourcePath)
    if (kind === 'occupied') {
      continue
    }

    if (kind === 'missing') {
      await symlink(sourcePath, targetPath, 'dir')
    }
    linkedPaths.push(relativePath)
  }

  if (linkedPaths.length > 0) {
    await excludeUnignoredWorktreePaths(worktreePath, linkedPaths)
  }

  return linkedPaths
}

/** Discovers `node_modules` directories under `repoRoot` without descending into them or ignored tool folders. */
async function findNodeModulesDirs(repoRoot: string): Promise<string[]> {
  const results: string[] = []
  await collectNodeModulesDirs(repoRoot, '', results)
  return results
}

async function collectNodeModulesDirs(
  currentDir: string,
  parentRelative: string,
  results: string[],
): Promise<void> {
  let entries
  try {
    entries = await readdir(currentDir, { withFileTypes: true })
  } catch {
    return
  }

  for (const entry of entries) {
    if (!entry.isDirectory()) {
      continue
    }

    const name = entry.name
    const nextRelative = parentRelative ? `${parentRelative}/${name}` : name
    if (name === NODE_MODULES_DIR) {
      results.push(nextRelative)
      continue
    }

    if (SKIPPED_SCAN_DIRS.has(name)) {
      continue
    }

    const nextDir = path.join(currentDir, name)
    await collectNodeModulesDirs(nextDir, nextRelative, results)
  }
}

async function isExistingDirectory(dirPath: string): Promise<boolean> {
  try {
    const stats = await stat(dirPath)
    const isDir = stats.isDirectory()
    return isDir
  } catch {
    return false
  }
}

async function inspectTargetPath(targetPath: string, sourcePath: string): Promise<TargetPathKind> {
  let stats
  try {
    stats = await lstat(targetPath)
  } catch {
    return 'missing'
  }

  if (!stats.isSymbolicLink()) {
    return 'occupied'
  }

  const linkTarget = await readlink(targetPath)
  const targetDir = path.dirname(targetPath)
  const resolvedTarget = path.resolve(targetDir, linkTarget)
  const matchesSource = sameRepoPath(resolvedTarget, sourcePath)
  if (matchesSource) {
    return 'linked'
  }

  return 'occupied'
}

/** Adds anchored entries to `.git/info/exclude` for symlinks that `.gitignore` rules with trailing slashes do not ignore. */
async function excludeUnignoredWorktreePaths(
  worktreePath: string,
  relativePaths: string[],
): Promise<void> {
  const unignoredPatterns: string[] = []
  for (const relativePath of relativePaths) {
    const ignored = await isPathIgnoredByGit(worktreePath, relativePath)
    if (!ignored) {
      unignoredPatterns.push(`/${relativePath}`)
    }
  }

  if (unignoredPatterns.length === 0) {
    return
  }

  const { stdout } = await execFileAsync('git', ['rev-parse', '--git-path', 'info/exclude'], {
    cwd: worktreePath,
  })
  const trimmedPath = stdout.trim()
  const excludePath = path.resolve(worktreePath, trimmedPath)
  const current = await readFileIfExists(excludePath)
  const currentLines = current.split(/\r?\n/).map((line) => line.trim())
  const existing = new Set(currentLines)
  const missing = unignoredPatterns.filter((pattern) => !existing.has(pattern))
  if (missing.length === 0) {
    return
  }

  const excludeDir = path.dirname(excludePath)
  await mkdir(excludeDir, { recursive: true })
  const prefix = current === '' || current.endsWith('\n') ? '' : '\n'
  const block = `${prefix}${missing.join('\n')}\n`
  await appendFile(excludePath, block, 'utf8')
}

async function isPathIgnoredByGit(worktreePath: string, relativePath: string): Promise<boolean> {
  try {
    await execFileAsync('git', ['check-ignore', '-q', relativePath], { cwd: worktreePath })
    return true
  } catch {
    return false
  }
}

async function readFileIfExists(filePath: string): Promise<string> {
  try {
    const content = await readFile(filePath, 'utf8')
    return content
  } catch {
    return ''
  }
}
