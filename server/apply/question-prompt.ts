import type { Comment, CommentReply } from '../schema.js'

function legacyAgentReplies(comment: Comment): CommentReply[] {
  if (!comment.agentReply) {
    return []
  }
  const inThread = (comment.replies ?? []).some(
    (reply) => reply.role === 'agent' && reply.body === comment.agentReply,
  )
  if (inThread) {
    return []
  }
  return [
    {
      id: 'legacy-agent',
      role: 'agent',
      body: comment.agentReply,
      createdAt: comment.resolvedAt ?? comment.createdAt,
    },
  ]
}

/** Full conversation for question auto-apply, oldest first after the opening comment. */
export function questionThreadMessages(comment: Comment): CommentReply[] {
  const merged = [...(comment.replies ?? []), ...legacyAgentReplies(comment)]
  return [...merged].sort(
    (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
  )
}

export function buildQuestionPrompt(comment: Comment, contextText: string): string {
  const lines = [
    'You are answering a code review question. Reply in 2–5 sentences.',
    'Do not edit any files.',
    'Use the commit and diff context below. Do not claim you lack the diff.',
    '',
    '--- Original comment ---',
    comment.body,
  ]

  for (const reply of questionThreadMessages(comment)) {
    const label = reply.role === 'agent' ? 'Agent' : 'Reviewer'
    lines.push('', `--- ${label} ---`, reply.body)
  }

  lines.push(
    '',
    'Answer the most recent reviewer message in the thread.',
    '',
    '--- Commit and diff context ---',
    contextText,
  )
  return lines.join('\n')
}

export function latestReviewerInstruction(comment: Comment): string {
  const replies = comment.replies ?? []
  for (let index = replies.length - 1; index >= 0; index--) {
    const reply = replies[index]!
    if (reply.role === 'reviewer') {
      return reply.body
    }
  }
  return comment.body
}

/**
 * The sparkle and auto-apply only add commits. When a comment needs a history
 * rewrite (split, combine, reorder), the agent replies with this marker and the
 * comment waits for Apply comments.
 */
export const HISTORY_REWRITE_MARKER = 'HISTORY_REWRITE_NEEDED'

/**
 * Emitted by the agent when the requested change is already present on the
 * branch tip and no file edits are needed.
 */
export const ALREADY_APPLIED_MARKER = 'ALREADY_APPLIED'

export function buildFixPrompt(
  contextText: string,
  comment: Comment,
  primaryPath: string | null,
): string {
  const instruction = latestReviewerInstruction(comment)
  const lines = [
    'You are applying one code review comment. Make only the change requested.',
    'Edit files in this repo. Do not amend existing commits; leave changes unstaged or staged only.',
    'Never run git commands that change history (commit, amend, rebase, reset, cherry-pick).',
    'When finished, stop. Do not commit (the tool commits for you).',
    `If the comment asks to split, combine, reorder, drop or reword commits, make no edits. Reply with exactly ${HISTORY_REWRITE_MARKER} and nothing else.`,
    `If the requested change is already present on the branch tip and no edits are needed, make no edits. Reply with exactly ${ALREADY_APPLIED_MARKER} and nothing else.`,
    'Otherwise you must modify at least one file. Do not reply with text only.',
  ]
  if (primaryPath) {
    lines.push(`Primary file: ${primaryPath}`)
  }
  lines.push('', '--- Original comment ---', comment.body)

  for (const reply of questionThreadMessages(comment)) {
    const label = reply.role === 'agent' ? 'Agent' : 'Reviewer'
    lines.push('', `--- ${label} ---`, reply.body)
  }

  lines.push(
    '',
    '--- Instruction to apply (required) ---',
    instruction,
    '',
    '--- Commit and diff context ---',
    contextText,
  )
  return lines.join('\n')
}