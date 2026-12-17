import { commentThreadReplies } from './commentThread.js'
import type { Comment, MessageEdit } from './types.js'

export function formatCommentHeaderContext(comment: Comment): string {
  if (comment.kind === 'commit') {
    return 'Comment on commit'
  }
  if (comment.kind === 'file') {
    return 'Comment on file'
  }
  if (comment.startLine === undefined || comment.startLine === comment.line) {
    return `Comment on line ${comment.line}`
  }
  return `Comment on lines ${comment.startLine}-${comment.line}`
}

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

export function countResolvedCommentsBySha(comments: Comment[]): Map<string, number> {
  const counts = new Map<string, number>()
  for (const comment of comments) {
    if (!isCommentResolved(comment)) continue
    counts.set(comment.commitSha, (counts.get(comment.commitSha) ?? 0) + 1)
  }
  return counts
}

export function hasUnreadAgentReply(comment: Comment): boolean {
  if (isCommentResolved(comment)) return false
  const replies = commentThreadReplies(comment)
  const latestReply = replies[replies.length - 1]
  if (!latestReply || latestReply.role !== 'agent') return false
  if (!comment.lastReadAt) return true
  const isUnread = latestReply.createdAt > comment.lastReadAt
  return isUnread
}

export function commitShasWithUnreadReplies(comments: Comment[]): Set<string> {
  const shas = new Set<string>()
  for (const comment of comments) {
    if (hasUnreadAgentReply(comment)) {
      shas.add(comment.commitSha)
    }
  }
  return shas
}
