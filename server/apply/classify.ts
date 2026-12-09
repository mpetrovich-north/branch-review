import type { Comment } from '../schema.js'

const QUESTION_START_PATTERN =
  /^\s*(why|what|how|should we|should i|can you explain|could you explain|is this|was this|are these|were these|do we|does this|did we|where|when|which)\b/i

const CHANGE_REQUEST_PATTERN =
  /\b(please|fix|change|rename|remove|add|use|replace|move|update|delete|drop|extract|split|merge|refactor|simplify|rewrite)\b/i

/** Classifies the thread's current intent so question clarifications stay read-only. */
export function classifyCommentIntentForApply(comment: Comment): 'fix' | 'question' {
  let intent = classifyCommentIntent(comment.body)
  const reviewerReplies = [...(comment.replies ?? [])]
    .filter((reply) => reply.role === 'reviewer')
    .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())

  for (const reply of reviewerReplies) {
    const replyIntent = classifyCommentIntent(reply.body)
    if (replyIntent === 'question') {
      intent = 'question'
    } else if (intent === 'question' && !asksForChange(reply.body)) {
      intent = 'question'
    } else {
      intent = 'fix'
    }
  }

  return intent
}

/** Classifies review comment intent so auto-apply does not invent code edits for questions. */
export function classifyCommentIntent(body: string): 'fix' | 'question' {
  const trimmed = body.trim()
  if (trimmed.length === 0) {
    return 'fix'
  }

  const question = looksLikeQuestion(trimmed)
  const changeRequest = asksForChange(trimmed)

  if (question && !changeRequest) {
    return 'question'
  }

  return 'fix'
}

function looksLikeQuestion(trimmed: string): boolean {
  const result = trimmed.endsWith('?') || QUESTION_START_PATTERN.test(trimmed)
  return result
}

function asksForChange(body: string): boolean {
  const result = CHANGE_REQUEST_PATTERN.test(body.trim())
  return result
}