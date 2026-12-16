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
