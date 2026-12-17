import type { Comment } from './types.js'

export type ApplyButtonTone = 'ready' | 'idle' | 'busy' | 'done'

export type ApplyButtonState = {
  label: string
  disabled: boolean
  tone: ApplyButtonTone
}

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
  autoApply,
  unresolvedCount,
  applying,
  allApplied = false,
}: {
  autoApply: boolean
  unresolvedCount: number
  applying: boolean
  allApplied?: boolean
}): ApplyButtonState {
  if (applying) {
    const state: ApplyButtonState = { label: 'Applying…', disabled: true, tone: 'busy' }
    return state
  }
  if (allApplied && unresolvedCount === 0) {
    const state: ApplyButtonState = {
      label: 'All comments applied',
      disabled: true,
      tone: 'done',
    }
    return state
  }
  if (autoApply) {
    const state: ApplyButtonState = {
      label: 'Auto Applying Comments',
      disabled: true,
      tone: 'idle',
    }
    return state
  }
  if (unresolvedCount === 0) {
    const state: ApplyButtonState = {
      label: 'No comments to apply',
      disabled: true,
      tone: 'idle',
    }
    return state
  }
  const noun = unresolvedCount === 1 ? 'comment' : 'comments'
  const state: ApplyButtonState = {
    label: `Apply ${unresolvedCount} ${noun}`,
    disabled: false,
    tone: 'ready',
  }
  return state
}

/** Matches openCommentsToApply on the server, so the label shows what the apply run takes. */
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
