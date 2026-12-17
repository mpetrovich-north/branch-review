import { hasMessageEdit } from './comments.js'
import type { Comment, CommitSummary, MessageEdit } from './types.js'

export type ApplyButtonTone = 'ready' | 'idle' | 'busy' | 'done'

export type ApplyButtonState = {
  label: string
  disabled: boolean
  tone: ApplyButtonTone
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
): string {
  if (tick <= 0 || phrases.length === 0) {
    return 'Applying…'
  }
  const index = (tick - 1) % phrases.length
  const phrase = phrases[index]
  return phrase
}

export function buildApplyButtonState({
  hasChanges,
  applying,
  allApplied = false,
}: {
  hasChanges: boolean
  applying: boolean
  allApplied?: boolean
}): ApplyButtonState {
  if (applying) {
    const state: ApplyButtonState = { label: 'Applying…', disabled: true, tone: 'busy' }
    return state
  }
  if (allApplied && !hasChanges) {
    const state: ApplyButtonState = {
      label: 'All changes applied',
      disabled: true,
      tone: 'done',
    }
    return state
  }
  if (!hasChanges) {
    const state: ApplyButtonState = {
      label: 'No changes to apply',
      disabled: true,
      tone: 'idle',
    }
    return state
  }
  const state: ApplyButtonState = {
    label: 'Apply changes and fixes',
    disabled: false,
    tone: 'ready',
  }
  return state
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
  const hasFixup = commits.some(isFixupCommit)
  if (hasFixup) {
    return true
  }
  const hasEdits = commits.some((commit) => hasMessageEdit(messageEdits[commit.sha]))
  return hasEdits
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
