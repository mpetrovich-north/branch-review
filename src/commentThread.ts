import type { Comment, CommentReply } from './types'

function sortRepliesChronologically(replies: CommentReply[]): CommentReply[] {
  return [...replies].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  )
}

/** Follow-up messages after the opening comment body (includes legacy agentReply). */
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
  return sortRepliesChronologically(replies)
}