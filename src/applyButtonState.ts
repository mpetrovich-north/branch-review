import { hasMessageEdit } from './comments.js'
import type { Comment, CommitSummary, MessageEdit } from './types.js'

export type ApplyButtonTone = 'ready' | 'idle' | 'busy' | 'done'

export type ApplyButtonAction = 'apply-comments' | 'cleanup-commits' | null

export type ApplyButtonState = {
  label: string
  disabled: boolean
  tone: ApplyButtonTone
  action: ApplyButtonAction
}

const FIXUP_SUBJECT = /^fixup!\s+/
const REVIEW_FIX_SUBJECT = /^fix\(review\):/i
const COMMENT_ID_TRAILER = /Applies review comment ([0-9A-Z]+)/

export const APPLY_LOADING_PHRASES: readonly string[] = [
  'Reticulating splines…',
  'Untangling diffs…',
  'Polishing syntax…',
  'Herding tokens…',
  'Calibrating hunks…',
  'Negotiating with git…',
  'Aligning brackets…',
  'Consulting the oracle…',
]

export function getApplyingLabel(
  tick: number,
  phrases: readonly string[] = APPLY_LOADING_PHRASES,
  initialLabel = 'Applying…',
): string {
  if (tick <= 0 || phrases.length === 0) {
    return initialLabel
  }
  const index = (tick - 1) % phrases.length
  const phrase = phrases[index]
  return phrase
}

export function buildApplyButtonState({
  openCommentCount,
  hasCleanupChanges,
  applying,
  applyingAction = null,
  allApplied = false,
}: {
  openCommentCount: number
  hasCleanupChanges: boolean
  applying: boolean
  applyingAction?: 'apply-comments' | 'cleanup-commits' | null
  allApplied?: boolean
}): ApplyButtonState {
  if (applying) {
    const busyLabel = applyingAction === 'cleanup-commits' ? 'Cleaning up…' : 'Applying…'
    const state: ApplyButtonState = {
      label: busyLabel,
      disabled: true,
      tone: 'busy',
      action: null,
    }
    return state
  }
  const hasAnyChanges = openCommentCount > 0 || hasCleanupChanges
  if (allApplied && !hasAnyChanges) {
    const state: ApplyButtonState = {
      label: 'All changes applied',
      disabled: true,
      tone: 'done',
      action: null,
    }
    return state
  }
  if (openCommentCount > 0) {
    const label =
      openCommentCount === 1
        ? 'Apply 1 comment'
        : `Apply ${openCommentCount} comments`
    const state: ApplyButtonState = {
      label,
      disabled: false,
      tone: 'ready',
      action: 'apply-comments',
    }
    return state
  }
  if (hasCleanupChanges) {
    const state: ApplyButtonState = {
      label: 'Clean up commits',
      disabled: false,
      tone: 'ready',
      action: 'cleanup-commits',
    }
    return state
  }
  const state: ApplyButtonState = {
    label: 'No changes to apply',
    disabled: true,
    tone: 'idle',
    action: null,
  }
  return state
}

/** True when there are fix-up commits or commit message edits to clean up. */
export function hasPendingCommitCleanups({
  commits,
  messageEdits,
}: {
  commits: Pick<CommitSummary, 'sha' | 'subject' | 'body'>[]
  messageEdits: Record<string, MessageEdit>
}): boolean {
  const hasFixup = commits.some(isFixupCommit)
  if (hasFixup) {
    return true
  }
  const hasEdits = commits.some((commit) => hasMessageEdit(messageEdits[commit.sha]))
  return hasEdits
}

/** True when there are open comments, fix-up commits, or commit message edits to apply. */
export function hasPendingChangesToApply({
  comments,
  commits,
  messageEdits,
}: {
  comments: Comment[]
  commits: Pick<CommitSummary, 'sha' | 'subject' | 'body'>[]
  messageEdits: Record<string, MessageEdit>
}): boolean {
  const openCount = countCommentsToApply(comments)
  if (openCount > 0) {
    return true
  }
  const hasCleanups = hasPendingCommitCleanups({ commits, messageEdits })
  return hasCleanups
}

/** True when a commit is a git `fixup!` commit or a `fix(review):` commit to fold. */
export function isFixupCommit(commit: Pick<CommitSummary, 'subject' | 'body'>): boolean {
  if (FIXUP_SUBJECT.test(commit.subject)) {
    return true
  }
  if (REVIEW_FIX_SUBJECT.test(commit.subject)) {
    return true
  }
  const hasTrailer = COMMENT_ID_TRAILER.test(commit.body)
  return hasTrailer
}

/** Matches openCommentsToApply on the server, so the button reflects what the apply run takes. */
export function countCommentsToApply(comments: Comment[]): number {
  const open = comments.filter((comment) => comment.resolved !== true && !comment.applyingAt)
  return open.length
}

/** True when any unresolved comment is currently being applied by an agent. */
export function hasApplyingComments(comments: Comment[]): boolean {
  const applying = comments.some(
    (comment) => comment.resolved !== true && Boolean(comment.applyingAt),
  )
  return applying
}
