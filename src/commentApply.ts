import type { Comment } from './types.ts'

export type CommentApplyUiState = 'manual' | 'pending' | 'paused' | 'working' | 'hidden'

export function commentApplyUiState(
  comment: Comment,
  autoApplyEnabled: boolean,
): CommentApplyUiState {
  if (comment.resolved === true) {
    return 'hidden'
  }

  if (comment.applyingAt) {
    return 'working'
  }

  if (autoApplyEnabled && (comment.autoApplyDueAt || comment.autoApplyPaused === true)) {
    return comment.autoApplyPaused === true ? 'paused' : 'pending'
  }

  return 'manual'
}

/**
 * Reply id (or null for the opening comment) that should show the in-progress
 * spinner while the agent runs. Matches latestReviewerInstruction on the server.
 */
export function applyingMessageReplyId(comment: Comment): string | null {
  const replies = comment.replies ?? []
  for (let index = replies.length - 1; index >= 0; index--) {
    const reply = replies[index]!
    if (reply.role === 'reviewer') {
      return reply.id
    }
  }
  return null
}

/** Dispatched to an agent but apply has not started yet (manual send or auto-apply queue). */
export function commentWaitingForAgent(comment: Comment): boolean {
  return comment.dispatched === true && comment.resolved !== true && !comment.applyingAt
}

export function msUntilAutoDispatch(comment: Comment, nowMs: number = Date.now()): number {
  if (!comment.autoApplyDueAt) {
    return 0
  }
  return Math.max(0, new Date(comment.autoApplyDueAt).getTime() - nowMs)
}