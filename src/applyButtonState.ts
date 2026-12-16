import type { Comment } from './types.js'

export type ApplyButtonTone = 'ready' | 'idle' | 'busy'

export type ApplyButtonState = {
  label: string
  disabled: boolean
  tone: ApplyButtonTone
}

export function buildApplyButtonState({
  autoApply,
  unresolvedCount,
  applying,
}: {
  autoApply: boolean
  unresolvedCount: number
  applying: boolean
}): ApplyButtonState {
  if (applying) {
    return { label: 'Applying…', disabled: true, tone: 'busy' }
  }
  if (autoApply) {
    return { label: 'Auto applying', disabled: true, tone: 'idle' }
  }
  if (unresolvedCount === 0) {
    return { label: 'No comments to apply', disabled: true, tone: 'idle' }
  }
  const noun = unresolvedCount === 1 ? 'comment' : 'comments'
  return { label: `Apply ${unresolvedCount} ${noun}`, disabled: false, tone: 'ready' }
}

/** Matches openCommentsToApply on the server, so the label shows what the apply run takes. */
export function countCommentsToApply(comments: Comment[]): number {
  const open = comments.filter((comment) => comment.resolved !== true && !comment.applyingAt)
  return open.length
}
