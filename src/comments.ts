import type { Comment } from './types'

export function isCommentResolved(comment: Comment): boolean {
  return comment.resolved === true
}

/** Written by the reviewer, not yet sent to an agent, not yet resolved. */
export function sendableToAgent(comments: Comment[]): Comment[] {
  return comments.filter((comment) => {
    if (comment.resolved === true || comment.dispatched === true) {
      return false
    }
    if (comment.autoApplyDueAt || comment.autoApplyPaused === true) {
      return false
    }
    return true
  })
}

export function sendableOnCommit(comments: Comment[], commitSha: string): Comment[] {
  return sendableToAgent(comments).filter((comment) => comment.commitSha === commitSha)
}
