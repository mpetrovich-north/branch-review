import type { Comment, MessageEdit } from './types.js'

export function isCommentResolved(comment: Comment): boolean {
  return comment.resolved === true
}

export function hasMessageEdit(edit: MessageEdit | undefined): boolean {
  if (!edit) return false
  return edit.subject !== undefined || edit.body !== undefined
}

export function countOpenCommentsBySha(
  comments: Comment[],
  messageEdits: Record<string, MessageEdit>,
): Map<string, number> {
  const counts = new Map<string, number>()
  for (const comment of comments) {
    if (isCommentResolved(comment)) continue
    counts.set(comment.commitSha, (counts.get(comment.commitSha) ?? 0) + 1)
  }
  for (const [sha, edit] of Object.entries(messageEdits)) {
    if (!hasMessageEdit(edit)) continue
    counts.set(sha, (counts.get(sha) ?? 0) + 1)
  }
  return counts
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
