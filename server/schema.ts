import { z } from 'zod'

export const lineTypeSchema = z.enum(['added', 'removed', 'unchanged'])

function lineSide(lineType: z.infer<typeof lineTypeSchema>): 'old' | 'new' {
  const side = lineType === 'removed' ? 'old' : 'new'
  return side
}

function isValidLineRange(value: {
  line: number
  startLine?: number
  lineType: z.infer<typeof lineTypeSchema>
  startLineType?: z.infer<typeof lineTypeSchema>
}): boolean {
  if (value.startLine === undefined) return true
  const startType = value.startLineType ?? value.lineType
  if (lineSide(startType) !== lineSide(value.lineType)) return true
  const ordered = value.startLine <= value.line
  return ordered
}

const commentResolvedFields = {
  /** When true, comment stays on disk but is treated as done. Omit or false = open. */
  resolved: z.boolean().optional(),
  resolvedAt: z.string().datetime().optional(),
}

const commentDispatchFields = {
  /** When true, the reviewer handed this comment to an agent. Omit or false = not sent. */
  dispatched: z.boolean().optional(),
  dispatchedAt: z.string().datetime().optional(),
}

export const commentReplySchema = z.object({
  id: z.string().min(1),
  role: z.enum(['reviewer', 'agent']),
  body: z.string().min(1),
  createdAt: z.string().datetime(),
})

const commentAutoApplyFields = {
  /** When auto-apply is on, dispatch fires at this time unless paused. */
  autoApplyDueAt: z.string().datetime().optional(),
  autoApplyPaused: z.boolean().optional(),
  /** Milliseconds left on the countdown when the reviewer paused. */
  autoApplyPausedRemainingMs: z.number().int().nonnegative().optional(),
  /** The server is running an agent for this comment. */
  applyingAt: z.string().datetime().optional(),
  /** @deprecated Prefer `replies`; kept for older comment files. */
  agentReply: z.string().optional(),
  applyError: z.string().optional(),
  applyCommitSha: z.string().min(1).optional(),
  replies: z.array(commentReplySchema).optional(),
  lastReadAt: z.string().datetime().optional(),
}

export const lineCommentSchema = z
  .object({
    id: z.string().min(1),
    kind: z.literal('line'),
    commitSha: z.string().min(1),
    path: z.string().min(1),
    /** Last line of the range (inclusive); comment thread anchors here. */
    line: z.number().int().positive(),
    /** First line of a multi-line range; omit for a single-line comment. */
    startLine: z.number().int().positive().optional(),
    /** Line type of `startLine` when the range spans mixed line types. */
    startLineType: lineTypeSchema.optional(),
    lineType: lineTypeSchema,
    snippet: z.string().optional(),
    body: z.string().min(1),
    createdAt: z.string().datetime(),
    ...commentResolvedFields,
    ...commentDispatchFields,
    ...commentAutoApplyFields,
  })
  .refine(isValidLineRange, {
    message: 'startLine must be <= line',
    path: ['startLine'],
  })

export const fileCommentSchema = z.object({
  id: z.string().min(1),
  kind: z.literal('file'),
  commitSha: z.string().min(1),
  path: z.string().min(1),
  body: z.string().min(1),
  createdAt: z.string().datetime(),
  ...commentResolvedFields,
  ...commentDispatchFields,
  ...commentAutoApplyFields,
})

export const commitCommentSchema = z.object({
  id: z.string().min(1),
  kind: z.literal('commit'),
  commitSha: z.string().min(1),
  body: z.string().min(1),
  createdAt: z.string().datetime(),
  ...commentResolvedFields,
  ...commentDispatchFields,
  ...commentAutoApplyFields,
})

export const commentSchema = z.discriminatedUnion('kind', [
  lineCommentSchema,
  fileCommentSchema,
  commitCommentSchema,
])

export const messageEditSchema = z
  .object({
    subject: z.string().min(1).optional(),
    body: z.string().optional(),
  })
  .refine((value) => value.subject !== undefined || value.body !== undefined, {
    message: 'message edit must include subject and/or body',
  })

export const commentsFileSchema = z.object({
  version: z.literal(1),
  branch: z.string().min(1),
  baseBranch: z.string().min(1),
  updatedAt: z.string().datetime(),
  comments: z.array(commentSchema),
  messageEdits: z.record(z.string(), messageEditSchema).default({}),
  reviewedShas: z.array(z.string().min(1)).default([]),
})

export const setReviewedSchema = z.object({
  reviewed: z.boolean(),
})

const autoApplyModelSchema = z
  .string()
  .trim()
  .transform((value) => (value.length > 0 ? value : undefined))
  .optional()

const autoApplyConfigFields = {
  autoApply: z.boolean().optional(),
  autoApplyDriver: z.enum(['cursor', 'claude']).optional(),
  autoApplyModel: autoApplyModelSchema,
  autoApplyDelaySeconds: z.number().int().min(0).max(300).optional(),
}

const tipShaFields = {
  /** Tip SHA last seen for reviewBranch. Used to heal renames. */
  reviewTipSha: z.string().min(1).optional(),
  /** Tip SHA last seen for baseBranch. Used to heal renames. */
  baseTipSha: z.string().min(1).optional(),
}

export const configSchema = z.object({
  baseBranch: z.string().min(1),
  reviewBranch: z.string().min(1),
  ...autoApplyConfigFields,
  ...tipShaFields,
})

/** Accepts older configs that only stored baseBranch. */
export const storedConfigSchema = z.object({
  baseBranch: z.string().min(1),
  reviewBranch: z.string().min(1).optional(),
  ...autoApplyConfigFields,
  // Older configs may hold `mcp`, a driver that no longer exists. Treat it as unset.
  autoApplyDriver: z.enum(['cursor', 'claude']).optional().catch(undefined),
  ...tipShaFields,
})

export const createLineCommentSchema = z
  .object({
    kind: z.literal('line'),
    commitSha: z.string().min(1),
    path: z.string().min(1),
    line: z.number().int().positive(),
    startLine: z.number().int().positive().optional(),
    startLineType: lineTypeSchema.optional(),
    lineType: lineTypeSchema,
    snippet: z.string().optional(),
    body: z.string().min(1),
  })
  .refine(isValidLineRange, {
    message: 'startLine must be <= line',
    path: ['startLine'],
  })

export const createFileCommentSchema = z.object({
  kind: z.literal('file'),
  commitSha: z.string().min(1),
  path: z.string().min(1),
  body: z.string().min(1),
})

export const createCommitCommentSchema = z.object({
  kind: z.literal('commit'),
  commitSha: z.string().min(1),
  body: z.string().min(1),
})

export const createCommentSchema = z.discriminatedUnion('kind', [
  createLineCommentSchema,
  createFileCommentSchema,
  createCommitCommentSchema,
])

export const addCommentReplySchema = z.object({
  body: z.string().min(1),
})

export const updateCommentReplySchema = z.object({
  body: z.string().min(1),
})

export const updateCommentSchema = z
  .object({
    body: z.string().min(1).optional(),
    resolved: z.boolean().optional(),
    dispatched: z.boolean().optional(),
    autoApplyPaused: z.boolean().optional(),
    lastReadAt: z.string().datetime().optional(),
  })
  .refine(
    (value) =>
      value.body !== undefined ||
      value.resolved !== undefined ||
      value.dispatched !== undefined ||
      value.autoApplyPaused !== undefined ||
      value.lastReadAt !== undefined,
    {
      message: 'Provide body, resolved, dispatched, autoApplyPaused and/or lastReadAt',
    },
  )

export const bulkUpdateCommentsSchema = z
  .object({
    ids: z.array(z.string().min(1)).min(1),
    body: z.string().min(1).optional(),
    resolved: z.boolean().optional(),
    dispatched: z.boolean().optional(),
  })
  .refine(
    (value) =>
      value.body !== undefined || value.resolved !== undefined || value.dispatched !== undefined,
    {
      message: 'Provide body, resolved and/or dispatched',
    },
  )

export const upsertMessageEditSchema = z
  .object({
    subject: z.union([z.string().min(1), z.null()]).optional(),
    body: z.union([z.string(), z.null()]).optional(),
  })
  .refine((value) => value.subject !== undefined || value.body !== undefined, {
    message: 'Provide subject and/or body (null clears that field)',
  })

export type Comment = z.infer<typeof commentSchema>
export type CommentReply = z.infer<typeof commentReplySchema>
export type UpdateCommentInput = z.infer<typeof updateCommentSchema>
export type MessageEdit = z.infer<typeof messageEditSchema>
export type CommentsFile = z.infer<typeof commentsFileSchema>
export type ReviewConfig = z.infer<typeof configSchema>
export type LineType = z.infer<typeof lineTypeSchema>
