import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { ulid } from 'ulid'
import { buildCommentContext } from '../../mcp/context.js'
import { getRepoRoot } from '../git.js'
import {
  isConfigReady,
  readComments,
  readConfig,
  mutateComments,
  type StoredConfig,
} from '../review-store.js'
import type { Comment, ReviewConfig } from '../schema.js'
import { classifyCommentIntentForApply } from './classify.js'
import {
  buildFixPrompt,
  buildQuestionPrompt,
  latestReviewerInstruction,
} from './question-prompt.js'
import { resolveApplyDriver } from './doctor.js'
import { runApplyDriver, type HeadlessDriver } from './driver.js'
import { commentChangeAlreadyApplied } from './apply-satisfaction.js'
import {
  applyWorktreeHasLocalChanges,
  cherryPickOntoReviewBranch,
  ensureApplyWorktree,
  syncApplyWorktreeToReviewBranch,
} from './worktree.js'

const execFileAsync = promisify(execFile)

const TICK_MS = 1_000
const watchedRepos = new Set<string>()
let timer: ReturnType<typeof setInterval> | null = null
const inFlight = new Set<string>()

export function registerApplyRepo(repoPath: string): void {
  watchedRepos.add(repoPath)
}

function delaySeconds(config: StoredConfig): number {
  const value = config.autoApplyDelaySeconds
  if (typeof value === 'number' && value >= 0) {
    return value
  }
  return 0
}

function autoApplyEnabled(config: StoredConfig | null): config is StoredConfig & { autoApply: true } {
  return Boolean(config && isConfigReady(config) && config.autoApply === true)
}

async function promoteDueDispatches(repoPath: string): Promise<void> {
  const config = await readConfig(repoPath)
  if (!autoApplyEnabled(config)) {
    return
  }

  const branch = config.reviewBranch!
  const base = config.baseBranch

  await mutateComments(repoPath, branch, base, (file) => {
    const now = Date.now()
    for (const comment of file.comments) {
      if (comment.resolved === true || comment.dispatched === true) {
        continue
      }
      if (comment.autoApplyPaused === true) {
        continue
      }
      const dueAt = comment.autoApplyDueAt
      if (!dueAt) {
        continue
      }
      if (new Date(dueAt).getTime() > now) {
        continue
      }
      comment.dispatched = true
      comment.dispatchedAt = new Date().toISOString()
      delete comment.autoApplyDueAt
      delete comment.autoApplyPausedRemainingMs
    }
  })
}

function firstReadyComment(comments: Comment[]): Comment | null {
  const ordered = [...comments].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  )

  const busy = ordered.some((c) => c.applyingAt && c.resolved !== true)

  if (busy) {
    return null
  }

  for (const comment of ordered) {
    if (comment.dispatched === true && comment.resolved !== true && !comment.applyingAt) {
      return comment
    }
  }

  return null
}

function targetPath(comment: Comment): string | null {
  if (comment.kind === 'line' || comment.kind === 'file') {
    return comment.path
  }
  return null
}

async function hasStagedChanges(worktree: string): Promise<boolean> {
  try {
    await execFileAsync('git', ['diff', '--cached', '--quiet'], { cwd: worktree })
    return false
  } catch {
    return true
  }
}

async function commitStaged(worktree: string, comment: Comment): Promise<string | null> {
  const subjectLine = latestReviewerInstruction(comment).split(/\r?\n/, 1)[0] ?? 'review fix'
  const short = subjectLine.length > 72 ? `${subjectLine.slice(0, 69)}…` : subjectLine
  const message = `fix(review): ${short}\n\nApplies review comment ${comment.id}.`

  const maxAttempts = 3
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    await execFileAsync('git', ['add', '-A'], { cwd: worktree })
    const changed = await hasStagedChanges(worktree)
    if (!changed) {
      return null
    }

    try {
      await execFileAsync('git', ['commit', '-m', message], { cwd: worktree })
      const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: worktree })
      return stdout.trim()
    } catch (error) {
      const hookRetried = attempt < maxAttempts - 1
      if (!hookRetried) {
        const detail = error instanceof Error ? error.message : String(error)
        throw new Error(
          `git commit failed after pre-commit hooks ran. Re-stage and commit manually, or retry auto-apply.\n${detail}`,
        )
      }
    }
  }

  return null
}

async function runOneApply(
  repoPath: string,
  commentId: string,
  driver: HeadlessDriver,
): Promise<void> {
  const config = await readConfig(repoPath)
  if (!isConfigReady(config)) {
    return
  }

  const branch = config.reviewBranch!
  const base = config.baseBranch
  const root = await getRepoRoot(repoPath)
  const worktree = await ensureApplyWorktree(root, branch)
  const resumeDirtyWorktree = await applyWorktreeHasLocalChanges(worktree)
  if (!resumeDirtyWorktree) {
    await syncApplyWorktreeToReviewBranch(worktree, branch)
  }

  let comment: Comment | undefined
  await mutateComments(repoPath, branch, base, (file) => {
    const index = file.comments.findIndex((c) => c.id === commentId)
    if (index === -1) {
      return
    }
    comment = file.comments[index]
    if (!comment || comment.resolved === true) {
      return
    }
    comment.applyingAt = new Date().toISOString()
  })

  if (!comment) {
    return
  }

  const intent = classifyCommentIntentForApply(comment)

  try {
    if (intent === 'question') {
      const answer = await runApplyDriver(driver, worktree, buildQuestionPrompt(comment), 'ask')
      const trimmed = answer.trim()
      await mutateComments(repoPath, branch, base, (file) => {
        const index = file.comments.findIndex((c) => c.id === commentId)
        if (index === -1) {
          return
        }
        const current = file.comments[index]!
        const agentReply = {
          id: ulid(),
          role: 'agent' as const,
          body: trimmed,
          createdAt: new Date().toISOString(),
        }
        current.replies = [...(current.replies ?? []), agentReply]
        current.agentReply = trimmed
        current.resolved = true
        current.resolvedAt = new Date().toISOString()
        delete current.applyingAt
        delete current.applyError
      })
      return
    }

    const ctx = await buildCommentContext(root, comment, 12)
    const contextText =
      ctx.commitMissing || !ctx.file
        ? '(Diff unavailable — follow the comment text.)'
        : ctx.hunk.map((line) => line.content).join('\n')

    if (!resumeDirtyWorktree) {
      await runApplyDriver(
        driver,
        worktree,
        buildFixPrompt(contextText, comment, targetPath(comment)),
        'edit',
      )
    }
    const worktreeCommitSha = await commitStaged(worktree, comment)
    if (!worktreeCommitSha) {
      if (await commentChangeAlreadyApplied(worktree, comment)) {
        await mutateComments(repoPath, branch, base, (file) => {
          const index = file.comments.findIndex((c) => c.id === commentId)
          if (index === -1) {
            return
          }
          const current = file.comments[index]!
          current.resolved = true
          current.resolvedAt = new Date().toISOString()
          delete current.applyingAt
          delete current.applyError
          delete current.dispatched
          delete current.dispatchedAt
        })
        return
      }
      throw new Error(
        'The agent made no file changes. If auto-apply is set up, the driver likely answered in text instead of editing. Take the comment back and try again after a server update, or apply the change locally.',
      )
    }

    const reviewCommitSha = await cherryPickOntoReviewBranch(repoPath, branch, worktreeCommitSha)

    await mutateComments(repoPath, branch, base, (file) => {
      const index = file.comments.findIndex((c) => c.id === commentId)
      if (index === -1) {
        return
      }
      const current = file.comments[index]!
      current.applyCommitSha = reviewCommitSha
      current.resolved = true
      current.resolvedAt = new Date().toISOString()
      delete current.applyingAt
      delete current.applyError
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    await mutateComments(repoPath, branch, base, (file) => {
      const index = file.comments.findIndex((c) => c.id === commentId)
      if (index === -1) {
        return
      }
      const current = file.comments[index]!
      delete current.dispatched
      delete current.dispatchedAt
      delete current.applyingAt
      current.applyError = message
    })
  }
}

async function tickRepo(repoPath: string): Promise<void> {
  if (inFlight.has(repoPath)) {
    return
  }

  const config = await readConfig(repoPath)
  if (!isConfigReady(config)) {
    return
  }

  inFlight.add(repoPath)
  try {
    if (autoApplyEnabled(config)) {
      await promoteDueDispatches(repoPath)
    }

    const branch = (config as ReviewConfig).reviewBranch
    const base = (config as ReviewConfig).baseBranch
    const file = await readComments(repoPath, branch, base)
    const next = firstReadyComment(file.comments)
    if (!next) {
      return
    }

    // `mcp` means the reviewer's own agent picks the comment up. Leave it alone.
    const driver = await resolveApplyDriver(config.autoApplyDriver)
    if (driver === 'mcp') {
      return
    }

    await runOneApply(repoPath, next.id, driver)
  } finally {
    inFlight.delete(repoPath)
  }
}

async function tickAll(): Promise<void> {
  for (const repoPath of watchedRepos) {
    await tickRepo(repoPath).catch((error) => {
      console.error('auto-apply tick failed', repoPath, error)
    })
  }
}

/** Starts the auto-apply loop (idempotent). */
export function startApplyOrchestrator(): void {
  if (timer) {
    return
  }
  timer = setInterval(() => {
    void tickAll()
  }, TICK_MS)
}

/** Runs one apply tick soon after the reviewer sends a comment with the sparkle button. */
export function kickApplyForRepo(repoPath: string): void {
  void tickRepo(repoPath).catch((error) => {
    console.error('apply kick failed', repoPath, error)
  })
}

export { delaySeconds as autoApplyDelaySeconds, firstReadyComment, tickRepo }