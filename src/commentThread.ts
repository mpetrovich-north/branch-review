import type { Comment, CommentReply } from './types'

function sortRepliesChronologically(replies: CommentReply[]): CommentReply[] {
  return [...replies].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  )
}

/** Follow-up messages after the opening comment body (includes legacy agentReply and applyCommitSha). */
export function commentThreadReplies(comment: Comment): CommentReply[] {
  const replies = [...(comment.replies ?? [])]
  if (comment.agentReply) {
    const duplicated = replies.some(
      (reply) => reply.role === 'agent' && reply.body === comment.agentReply,
    )
    if (!duplicated) {
      replies.push({
        id: 'legacy-agent',
        role: 'agent',
        body: comment.agentReply,
        createdAt: comment.resolvedAt ?? comment.createdAt,
      })
    }
  }
  if (comment.applyCommitSha) {
    const shortSha = comment.applyCommitSha.slice(0, 7)
    const hasApplyReply = replies.some(
      (reply) => reply.role === 'agent' && reply.body.includes(shortSha),
    )
    if (!hasApplyReply) {
      replies.push({
        id: 'legacy-apply-commit',
        role: 'agent',
        body: `Applied in commit ${shortSha}.`,
        createdAt: comment.resolvedAt ?? comment.createdAt,
      })
    }
  }
  const sorted = sortRepliesChronologically(replies)
  return sorted
}