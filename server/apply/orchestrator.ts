import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { ulid } from 'ulid'
import { buildCommentContext, formatCommentContextText } from '../../mcp/context.js'
import { isFixupCommit } from '../../src/fixup.js'
import { getCommitMessage, getRepoRoot } from '../git.js'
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
  ALREADY_APPLIED_MARKER,
  buildFixPrompt,
  buildQuestionPrompt,
  HISTORY_REWRITE_MARKER,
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
  const message = `Applies review comment ${comment.id}.\nReview-Target: ${comment.commitSha}`

  const maxAttempts = 3
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    await execFileAsync('git', ['add', '-A'], { cwd: worktree })
    const changed = await hasStagedChanges(worktree)
    if (!changed) {
      return null
    }

    try {
      await execFileAsync('git', ['commit', `--fixup=${comment.commitSha}`, '-m', message], {
        cwd: worktree,
      })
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

/** Raised when the agent breaks the rule that the sparkle and auto-apply only add commits. */
class AdditiveOnlyError extends Error {}

async function worktreeHeadSha(worktree: string): Promise<string> {
  const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: worktree })
  return stdout.trim()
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
    const found = file.comments[index]
    if (!found || found.resolved === true || found.dispatched !== true) {
      return
    }
    comment = found
    comment.applyingAt = new Date().toISOString()
  })

  if (!comment) {
    return
  }

  const intent = classifyCommentIntentForApply(comment)

  try {
    const ctx = await buildCommentContext(root, comment, 12)
    const contextText = formatCommentContextText(ctx)

    if (intent === 'question') {
      const answer = await runApplyDriver(
        driver,
        worktree,
        buildQuestionPrompt(comment, contextText),
        'ask',
        undefined,
        config.autoApplyModel,
      )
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
        delete current.dispatched
        delete current.dispatchedAt
        delete current.applyingAt
        delete current.applyError
        delete current.autoApplyDueAt
        delete current.autoApplyPaused
        delete current.autoApplyPausedRemainingMs
      })
      return
    }

    const startSha = await worktreeHeadSha(worktree)
    let agentOutput = ''
    if (!resumeDirtyWorktree) {
      agentOutput = await runApplyDriver(
        driver,
        worktree,
        buildFixPrompt(contextText, comment, targetPath(comment)),
        'edit',
        undefined,
        config.autoApplyModel,
      )
      if (agentOutput.includes(HISTORY_REWRITE_MARKER)) {
        throw new AdditiveOnlyError(
          'This comment needs a history rewrite (split, combine or reorder commits). ' +
            'The sparkle and auto-apply only add new commits. Use "Apply comments" for this comment.',
        )
      }
    }
    const endSha = await worktreeHeadSha(worktree)
    if (endSha !== startSha) {
      throw new AdditiveOnlyError(
        'The agent changed git history. The sparkle and auto-apply only add new commits, so the change was discarded. ' +
          'Use "Apply comments" for comments that need a history rewrite.',
      )
    }
    const worktreeCommitSha = await commitStaged(worktree, comment)
    if (!worktreeCommitSha) {
      const alreadyApplied =
        agentOutput.includes(ALREADY_APPLIED_MARKER) ||
        (await commentChangeAlreadyApplied(worktree, comment))
      if (alreadyApplied) {
        await mutateComments(repoPath, branch, base, (file) => {
          const index = file.comments.findIndex((c) => c.id === commentId)
          if (index === -1) {
            return
          }
          const current = file.comments[index]!
          const now = new Date().toISOString()
          const agentReply = {
            id: ulid(),
            role: 'agent' as const,
            body: 'Changes are already present on the branch.',
            createdAt: now,
          }
          current.replies = [...(current.replies ?? []), agentReply]
          current.resolved = true
          current.resolvedAt = now
          delete current.applyingAt
          delete current.applyError
          delete current.dispatched
          delete current.dispatchedAt
        })
        return
      }
      const noChangesMessage = buildNoFileChangesMessage(agentOutput)
      throw new Error(noChangesMessage)
    }

    const reviewCommitSha = await cherryPickOntoReviewBranch(repoPath, branch, worktreeCommitSha)

    await mutateComments(repoPath, branch, base, (file) => {
      const index = file.comments.findIndex((c) => c.id === commentId)
      if (index === -1) {
        return
      }
      const current = file.comments[index]!
      const now = new Date().toISOString()
      const replyBody = reviewCommitSha
        ? `Applied in commit ${reviewCommitSha.slice(0, 7)}.`
        : 'Changes are already present on the branch.'
      const agentReply = {
        id: ulid(),
        role: 'agent' as const,
        body: replyBody,
        createdAt: now,
      }
      current.replies = [...(current.replies ?? []), agentReply]
      if (reviewCommitSha) {
        current.applyCommitSha = reviewCommitSha
      } else {
        delete current.applyCommitSha
        delete current.dispatched
        delete current.dispatchedAt
      }
      current.resolved = true
      current.resolvedAt = now
      delete current.applyingAt
      delete current.applyError
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (error instanceof AdditiveOnlyError) {
      // Drop any edits or commits the agent made, so they cannot leak into the next comment.
      await syncApplyWorktreeToReviewBranch(worktree, branch).catch(() => {})
    }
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

const MAX_AGENT_OUTPUT_CHARS = 400

/** Formats the error shown when the agent exits cleanly without changing any files. */
function buildNoFileChangesMessage(agentOutput: string): string {
  const trimmed = agentOutput.trim()
  if (!trimmed) {
    const emptyMessage =
      'The agent made no file changes. Review the comment and retry, or apply the change locally.'
    return emptyMessage
  }
  const bounded =
    trimmed.length > MAX_AGENT_OUTPUT_CHARS
      ? `${trimmed.slice(0, MAX_AGENT_OUTPUT_CHARS - 3)}...`
      : trimmed
  const outputMessage = `The agent made no file changes. Agent response: ${bounded}`
  return outputMessage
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

    if (next.kind === 'commit') {
      const message = await getCommitMessage(repoPath, next.commitSha)
      if (!message || isFixupCommit(message)) {
        await mutateComments(repoPath, branch, base, (current) => {
          const pending = current.comments.find((comment) => comment.id === next.id)
          if (!pending) return
          delete pending.dispatched
          delete pending.dispatchedAt
        })
        return
      }
    }
    const driver = await resolveApplyDriver(config.autoApplyDriver)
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

const IDLE_POLL_MS = 500
const IDLE_WAIT_LIMIT_MS = 15 * 60 * 1_000

/**
 * Runs `work` while no auto-apply tick runs for this repo, and blocks new ticks.
 * Apply comments uses it so two agents never edit the same branch at once.
 */
export async function withRepoApplyLock<T>(repoPath: string, work: () => Promise<T>): Promise<T> {
  const startedAt = Date.now()
  while (inFlight.has(repoPath)) {
    if (Date.now() - startedAt > IDLE_WAIT_LIMIT_MS) {
      throw new Error('Timed out waiting for the running apply to finish.')
    }
    await new Promise((resolve) => setTimeout(resolve, IDLE_POLL_MS))
  }
  inFlight.add(repoPath)
  try {
    return await work()
  } finally {
    inFlight.delete(repoPath)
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