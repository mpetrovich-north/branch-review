import { realpathSync } from 'node:fs'
import { access, rm } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import path from 'node:path'
import { promisify } from 'node:util'
import { getRepoRoot } from '../git.js'

const execFileAsync = promisify(execFile)

const WORKTREE_DIR = 'auto-apply'
const REVIEW_PUBLISH_DIR = 'review-publish'
const PLAN_WORKTREE_DIR = 'plan'
const PLAN_BRANCH = 'branch-review/plan'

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
    return worktreePath
  }

  await execFileAsync('git', ['worktree', 'add', '-B', 'branch-review/auto-apply', worktreePath, reviewBranch], {
    cwd: root,
  })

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
 * not checked out in any existing worktree.
 */
export async function cherryPickOntoReviewBranch(
  repoPath: string,
  reviewBranch: string,
  commitSha: string,
): Promise<string> {
  const root = await getRepoRoot(repoPath)
  const cwd = await resolveReviewBranchGitCwd(root, reviewBranch)
  if (isReviewPublishGitCwd(root, cwd)) {
    await syncWorktreeToBranch(cwd, reviewBranch, root)
  }

  try {
    await execFileAsync('git', ['cherry-pick', commitSha], { cwd })
  } catch (error) {
    await execFileAsync('git', ['cherry-pick', '--abort'], { cwd }).catch(() => {})
    throw error
  }

  if (isReviewPublishGitCwd(root, cwd)) {
    await publishDetachedBranchRef(cwd, reviewBranch)
  }

  const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd })
  return stdout.trim()
}
/** Path of the scratch worktree where Apply review fixes may rewrite history. */
export function planWorktreePath(repoPath: string): string {
  return path.join(repoPath, '.branch-review', 'worktrees', PLAN_WORKTREE_DIR)
}

/**
 * Gives Apply review fixes a clean scratch worktree on `branch-review/plan`, reset to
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
    return worktreePath
  }

  if (exists) {
    await rm(worktreePath, { recursive: true, force: true })
  }
  await execFileAsync('git', ['worktree', 'prune'], { cwd: root })
  await execFileAsync('git', ['worktree', 'add', '-B', PLAN_BRANCH, worktreePath, reviewBranch], {
    cwd: root,
  })
  return worktreePath
}
