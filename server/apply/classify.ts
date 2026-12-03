import type { Comment } from '../schema.js'

/** Classifies review comment intent so auto-apply does not invent code edits for questions. */
export function classifyCommentIntent(body: string): 'fix' | 'question' {
  const trimmed = body.trim()
  if (trimmed.length === 0) {
    return 'fix'
  }

  const looksLikeQuestion =
    trimmed.endsWith('?') ||
    /^\s*(why|what|how|should we|should i|can you explain|is this|was this|do we|does this)\b/i.test(
      trimmed,
    )

  const asksForChange =
    /\b(please|fix|change|rename|remove|add|use|replace|move|update|delete|extract|split|merge)\b/i.test(
      trimmed,
    )

  if (looksLikeQuestion && !asksForChange) {
    return 'question'
  }

  return 'fix'
}

/** Uses the latest reviewer message when the thread has follow-up replies. */
export function classifyCommentIntentForApply(comment: Comment): 'fix' | 'question' {
  const replies = comment.replies ?? []
  for (let index = replies.length - 1; index >= 0; index--) {
    const reply = replies[index]!
    if (reply.role === 'reviewer') {
      return classifyCommentIntent(reply.body)
    }
  }
  return classifyCommentIntent(comment.body)
}