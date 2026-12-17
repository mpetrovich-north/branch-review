import { mkdir, readFile, rename, writeFile, access } from 'node:fs/promises'
import path from 'node:path'
import { ulid } from 'ulid'
import { isFixupCommit } from '../src/fixup.js'
import { withFileLock } from './file-lock.js'
import {
  branchExists,
  detectDefaultBranch,
  findLocalBranchByTip,
  getCommitMessage,
  resolveCommitish,
} from './git.js'
import {
  commentsFileSchema,
  configSchema,
  createCommentSchema,
  storedConfigSchema,
  addCommentReplySchema,
  updateCommentReplySchema,
  updateCommentSchema,
  setReviewedSchema,
  upsertMessageEditSchema,
  type Comment,
  type CommentsFile,
  type MessageEdit,
  type ReviewConfig,
  type UpdateCommentInput,
} from './schema.js'

export type StoredConfig = {
  baseBranch: string
  reviewBranch?: string
  autoApply?: boolean
  autoApplyDriver?: 'cursor' | 'claude'
  autoApplyModel?: string
  autoApplyDelaySeconds?: number
  reviewTipSha?: string
  baseTipSha?: string
}

const REVIEW_DIR = '.branch-review'
const GITIGNORE_CONTENTS = `*
`

export function branchSlug(branch: string): string {
  return branch.replace(/\//g, '--')
}

function reviewRoot(repoPath: string): string {
  return path.join(repoPath, REVIEW_DIR)
}

function configPath(repoPath: string): string {
  return path.join(reviewRoot(repoPath), 'config.json')
}

function layersConfigPath(repoPath: string): string {
  return path.join(reviewRoot(repoPath), 'layers.json')
}

function commentsPath(repoPath: string, branch: string): string {
  return path.join(reviewRoot(repoPath), 'comments', `${branchSlug(branch)}.json`)
}

function commentsLockPath(repoPath: string, branch: string): string {
  return `${commentsPath(repoPath, branch)}.lock`
}

/** Rename is atomic, so a reader never observes a half-written file. */
async function writeJsonAtomic(target: string, value: unknown): Promise<void> {
  const temp = `${target}.${process.pid}.tmp`
  await writeFile(temp, `${JSON.stringify(value, null, 2)}\n`, 'utf8')
  await rename(temp, target)
}

async function ensureReviewDir(repoPath: string): Promise<void> {
  const root = reviewRoot(repoPath)
  const commentsDir = path.join(root, 'comments')
  await mkdir(commentsDir, { recursive: true })
  const gitignorePath = path.join(root, '.gitignore')
  try {
    await access(gitignorePath)
  } catch {
    await writeFile(gitignorePath, GITIGNORE_CONTENTS, 'utf8')
  }
}

/**
 * Drops or renames config branches that no longer resolve.
 * Persists the healed config so the next request does not repeat the work.
 */
async function sanitizeConfig(
  repoPath: string,
  config: StoredConfig,
): Promise<StoredConfig | null> {
  let reviewBranch = config.reviewBranch
  let baseBranch = config.baseBranch
  let reviewTipSha = config.reviewTipSha
  let baseTipSha = config.baseTipSha
  let changed = false

  if (reviewBranch && !(await branchExists(repoPath, reviewBranch))) {
    const healed = reviewTipSha
      ? await findLocalBranchByTip(repoPath, reviewTipSha, reviewBranch)
      : null
    if (healed) {
      reviewBranch = healed
      changed = true
    } else {
      reviewBranch = undefined
      reviewTipSha = undefined
      changed = true
    }
  }

  if (!(await branchExists(repoPath, baseBranch))) {
    const healed = baseTipSha
      ? await findLocalBranchByTip(repoPath, baseTipSha, baseBranch)
      : null
    if (healed) {
      baseBranch = healed
      changed = true
    } else {
      const fallback = await detectDefaultBranch(repoPath)
      if (!(await branchExists(repoPath, fallback))) {
        return null
      }
      baseBranch = fallback
      baseTipSha = undefined
      changed = true
    }
  }

  if (reviewBranch && reviewBranch === baseBranch) {
    reviewBranch = undefined
    reviewTipSha = undefined
    changed = true
  }

  // Keep tip SHAs fresh so a later `git branch -m` can heal by tip.
  if (reviewBranch) {
    try {
      const tip = await resolveCommitish(repoPath, reviewBranch)
      if (tip !== reviewTipSha) {
        reviewTipSha = tip
        changed = true
      }
    } catch {
      /* branchExists passed; leave the prior tip if resolve races */
    }
  }
  try {
    const tip = await resolveCommitish(repoPath, baseBranch)
    if (tip !== baseTipSha) {
      baseTipSha = tip
      changed = true
    }
  } catch {
    /* leave the prior tip */
  }

  // The git calls above take time. Take the apply settings from disk now, so a
  // toggle saved meanwhile is not written back with its old value.
  const settings = changed ? await readCurrentApplySettings(repoPath, config) : config

  const next: StoredConfig = {
    baseBranch,
    ...(reviewBranch ? { reviewBranch } : {}),
    ...(settings.autoApply !== undefined ? { autoApply: settings.autoApply } : {}),
    ...(settings.autoApplyDriver ? { autoApplyDriver: settings.autoApplyDriver } : {}),
    ...(settings.autoApplyModel ? { autoApplyModel: settings.autoApplyModel } : {}),
    ...(settings.autoApplyDelaySeconds !== undefined
      ? { autoApplyDelaySeconds: settings.autoApplyDelaySeconds }
      : {}),
    ...(reviewTipSha ? { reviewTipSha } : {}),
    ...(baseTipSha ? { baseTipSha } : {}),
  }

  if (changed) {
    await ensureReviewDir(repoPath)
    await writeJsonAtomic(configPath(repoPath), next)
  }
  return next
}

async function readCurrentApplySettings(
  repoPath: string,
  fallback: StoredConfig,
): Promise<StoredConfig> {
  try {
    const raw = await readFile(configPath(repoPath), 'utf8')
    const current = storedConfigSchema.parse(JSON.parse(raw))
    return current
  } catch {
    return fallback
  }
}

export async function readConfig(repoPath: string): Promise<StoredConfig | null> {
  try {
    const raw = await readFile(configPath(repoPath), 'utf8')
    const parsed = storedConfigSchema.parse(JSON.parse(raw))
    return await sanitizeConfig(repoPath, parsed)
  } catch {
    return null
  }
}

/**
 * Reads the optional per-repo layer rules for the Layer view. The shape is checked in the UI.
 * Returns null when the file is missing or is not valid JSON.
 */
export async function readLayersConfig(repoPath: string): Promise<unknown> {
  let raw: string
  try {
    raw = await readFile(layersConfigPath(repoPath), 'utf8')
  } catch {
    return null
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    return parsed
  } catch {
    console.warn(`branch-review: ${layersConfigPath(repoPath)} is not valid JSON, using default layers`)
    return null
  }
}

export function isConfigReady(config: StoredConfig | null): config is ReviewConfig {
  return Boolean(config?.baseBranch && config.reviewBranch)
}

export async function writeConfig(repoPath: string, config: ReviewConfig): Promise<ReviewConfig> {
  await ensureReviewDir(repoPath)
  const parsed = configSchema.parse(config)
  let reviewTipSha: string | undefined
  let baseTipSha: string | undefined
  try {
    reviewTipSha = await resolveCommitish(repoPath, parsed.reviewBranch)
  } catch {
    /* tip stamped on the next successful read/write */
  }
  try {
    baseTipSha = await resolveCommitish(repoPath, parsed.baseBranch)
  } catch {
    /* tip stamped on the next successful read/write */
  }
  const stored: StoredConfig = {
    ...parsed,
    ...(reviewTipSha ? { reviewTipSha } : {}),
    ...(baseTipSha ? { baseTipSha } : {}),
  }
  await writeJsonAtomic(configPath(repoPath), stored)
  if (parsed.autoApply !== true) {
    await cancelQueuedAutoApply(repoPath, parsed.reviewBranch, parsed.baseBranch)
  }
  return parsed
}

/**
 * Stops every countdown and takes back every comment that waits for the agent
 * but has not started, so nothing sends itself after auto-apply is off.
 * A run that already started is left alone.
 */
async function cancelQueuedAutoApply(
  repoPath: string,
  branch: string,
  baseBranch: string,
): Promise<void> {
  const current = await readComments(repoPath, branch, baseBranch)
  const hasQueued = current.comments.some(
    (comment) =>
      comment.autoApplyDueAt !== undefined ||
      comment.autoApplyPaused === true ||
      isWaitingForAgent(comment),
  )
  if (!hasQueued) {
    return
  }
  await mutateComments(repoPath, branch, baseBranch, (file) => {
    for (const comment of file.comments) {
      delete comment.autoApplyDueAt
      delete comment.autoApplyPaused
      delete comment.autoApplyPausedRemainingMs
      if (isWaitingForAgent(comment)) {
        delete comment.dispatched
        delete comment.dispatchedAt
      }
    }
  })
}

function isWaitingForAgent(comment: Comment): boolean {
  return comment.dispatched === true && comment.resolved !== true && !comment.applyingAt
}

type SchemaIssue = { path: (string | number)[]; message: string }

/** Point at the offending field; a zod error stringifies to unreadable json. */
function describeReadFailure(error: unknown): string {
  if (error !== null && typeof error === 'object' && 'issues' in error) {
    const [issue] = (error as { issues: SchemaIssue[] }).issues
    if (issue !== undefined) {
      const where = issue.path.length > 0 ? issue.path.join('.') : 'the file'
      return `${where} is not valid (${issue.message})`
    }
  }
  return error instanceof Error ? (error.message.split('\n')[0] ?? 'unreadable') : String(error)
}

function emptyCommentsFile(branch: string, baseBranch: string): CommentsFile {
  return {
    version: 1,
    branch,
    baseBranch,
    updatedAt: new Date().toISOString(),
    comments: [],
    messageEdits: {},
    reviewedShas: [],
  }
}

/**
 * Brief early draft stored `line` as the first line and `endLine` as the last.
 * Canonical form is GitHub-style: `line` = last (anchor), optional `startLine` = first.
 */
function migrateLegacyLineRange(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw
  const file = raw as { comments?: unknown[] }
  if (!Array.isArray(file.comments)) return raw
  return {
    ...file,
    comments: file.comments.map((comment) => {
      if (!comment || typeof comment !== 'object') return comment
      const c = comment as Record<string, unknown>
      if (c.kind !== 'line') return comment
      if (typeof c.endLine !== 'number') return comment
      const endLine = c.endLine
      const { endLine: _drop, ...rest } = c
      if (typeof c.line === 'number' && c.startLine === undefined) {
        return {
          ...rest,
          ...(c.line !== endLine ? { startLine: c.line } : {}),
          line: endLine,
        }
      }
      return rest
    }),
  }
}

export async function readComments(
  repoPath: string,
  branch: string,
  baseBranch: string,
): Promise<CommentsFile> {
  await ensureReviewDir(repoPath)
  const target = commentsPath(repoPath, branch)

  let raw: string
  try {
    raw = await readFile(target, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return emptyCommentsFile(branch, baseBranch)
    }
    throw error
  }

  try {
    return commentsFileSchema.parse(migrateLegacyLineRange(JSON.parse(raw)))
  } catch (error) {
    const detail = describeReadFailure(error)
    throw Object.assign(
      new Error(
        `Could not read ${target}: ${detail}. Fix or move that file. ` +
          'Treating it as empty would discard the comments it holds.',
      ),
      { status: 500 },
    )
  }
}

async function writeCommentsFile(repoPath: string, file: CommentsFile): Promise<CommentsFile> {
  await ensureReviewDir(repoPath)
  const parsed = commentsFileSchema.parse({
    ...file,
    updatedAt: new Date().toISOString(),
  })
  await writeJsonAtomic(commentsPath(repoPath, parsed.branch), parsed)
  return parsed
}

/**
 * Run a read-modify-write on the comments file while holding its lock, so a
 * concurrent writer in another process cannot drop the change.
 */
export async function mutateComments(
  repoPath: string,
  branch: string,
  baseBranch: string,
  mutate: (file: CommentsFile) => void | Promise<void>,
): Promise<CommentsFile> {
  await ensureReviewDir(repoPath)
  return withFileLock(commentsLockPath(repoPath, branch), async () => {
    const file = await readComments(repoPath, branch, baseBranch)
    await mutate(file)
    for (const comment of file.comments) {
      if (comment.kind !== 'commit' || comment.resolved || comment.applyingAt) continue
      if (!comment.dispatched && !comment.autoApplyDueAt) continue
      const message = await getCommitMessage(repoPath, comment.commitSha)
      if (!message || !isFixupCommit(message)) continue
      delete comment.dispatched
      delete comment.dispatchedAt
      delete comment.autoApplyDueAt
      delete comment.autoApplyPaused
      delete comment.autoApplyPausedRemainingMs
    }
    file.branch = branch
    file.baseBranch = baseBranch
    return writeCommentsFile(repoPath, file)
  })
}

function normalizeSnippet(snippet: string | undefined): string | undefined {
  if (snippet === undefined) return undefined
  if (snippet.trim() === '') return undefined
  return snippet
}

export async function addComment(
  repoPath: string,
  branch: string,
  baseBranch: string,
  input: unknown,
): Promise<CommentsFile> {
  const data = createCommentSchema.parse(input)
  const stored = await readConfig(repoPath)
  const scheduleAuto = stored?.autoApply === true
  const delaySeconds =
    typeof stored?.autoApplyDelaySeconds === 'number' && stored.autoApplyDelaySeconds >= 0
      ? stored.autoApplyDelaySeconds
      : 0
  const delayMs = scheduleAuto ? delaySeconds * 1000 : 0

  return mutateComments(repoPath, branch, baseBranch, (file) => {
    let comment: Comment
    if (data.kind === 'line') {
      comment = {
        id: ulid(),
        kind: 'line',
        commitSha: data.commitSha,
        path: data.path,
        line: data.line,
        lineType: data.lineType,
        body: data.body,
        createdAt: new Date().toISOString(),
      }
      const isCrossType =
        data.startLineType !== undefined && data.startLineType !== data.lineType
      if (data.startLine !== undefined && (data.startLine !== data.line || isCrossType)) {
        comment.startLine = data.startLine
        if (isCrossType) {
          comment.startLineType = data.startLineType
        }
      }
      const snippet = normalizeSnippet(data.snippet)
      if (snippet !== undefined) {
        comment.snippet = snippet
      }
    } else if (data.kind === 'file') {
      comment = {
        id: ulid(),
        kind: 'file',
        commitSha: data.commitSha,
        path: data.path,
        body: data.body,
        createdAt: new Date().toISOString(),
      }
    } else {
      comment = {
        id: ulid(),
        kind: 'commit',
        commitSha: data.commitSha,
        body: data.body,
        createdAt: new Date().toISOString(),
      }
    }

    if (scheduleAuto) {
      comment.autoApplyPaused = false
      if (delayMs <= 0) {
        comment.dispatched = true
        comment.dispatchedAt = new Date().toISOString()
      } else {
        comment.autoApplyDueAt = new Date(Date.now() + delayMs).toISOString()
      }
    }

    file.comments.push(comment)
  })
}

function applyCommentUpdate(comment: Comment, data: UpdateCommentInput): Comment {
  const next: Comment = { ...comment }
  if (data.body !== undefined) {
    next.body = data.body
  }
  if (data.resolved !== undefined) {
    if (data.resolved) {
      next.resolved = true
      next.resolvedAt = new Date().toISOString()
    } else {
      delete next.resolved
      delete next.resolvedAt
      delete next.dispatched
      delete next.dispatchedAt
    }
  }
  if (data.dispatched !== undefined) {
    if (data.dispatched) {
      next.dispatched = true
      next.dispatchedAt = new Date().toISOString()
      delete next.autoApplyDueAt
      delete next.autoApplyPaused
      delete next.autoApplyPausedRemainingMs
    } else {
      delete next.dispatched
      delete next.dispatchedAt
      delete next.applyingAt
      delete next.applyError
    }
  }

  if (data.autoApplyPaused !== undefined) {
    if (data.autoApplyPaused) {
      next.autoApplyPaused = true
      const dueMs = next.autoApplyDueAt ? new Date(next.autoApplyDueAt).getTime() : Date.now()
      const remaining = Math.max(0, dueMs - Date.now())
      next.autoApplyPausedRemainingMs = remaining
      delete next.autoApplyDueAt
    } else {
      delete next.autoApplyPaused
      const remaining = next.autoApplyPausedRemainingMs ?? 0
      delete next.autoApplyPausedRemainingMs
      next.autoApplyDueAt = new Date(Date.now() + remaining).toISOString()
    }
  }

  if (data.lastReadAt !== undefined) {
    next.lastReadAt = data.lastReadAt
  }

  return next
}

function reopenCommentForAgent(comment: Comment): void {
  delete comment.resolved
  delete comment.resolvedAt
  delete comment.dispatched
  delete comment.dispatchedAt
  delete comment.applyingAt
  delete comment.applyError
}

function dispatchCommentToAgent(comment: Comment): void {
  comment.dispatched = true
  comment.dispatchedAt = new Date().toISOString()
  delete comment.autoApplyDueAt
  delete comment.autoApplyPaused
  delete comment.autoApplyPausedRemainingMs
}

function queueForAutoApply(comment: Comment, scheduleAuto: boolean, delayMs: number): void {
  if (!scheduleAuto) {
    return
  }

  comment.autoApplyPaused = false
  delete comment.autoApplyPausedRemainingMs
  if (delayMs <= 0) {
    dispatchCommentToAgent(comment)
    delete comment.autoApplyDueAt
  } else {
    delete comment.dispatched
    delete comment.dispatchedAt
    comment.autoApplyDueAt = new Date(Date.now() + delayMs).toISOString()
  }
}

/** Reopens the comment and queues the full thread for auto-apply after a reviewer edits a reply. */
function handoffThreadAfterReplyChange(comment: Comment, scheduleAuto: boolean, delayMs: number): void {
  reopenCommentForAgent(comment)
  queueForAutoApply(comment, scheduleAuto, delayMs)
}

export async function addCommentReply(
  repoPath: string,
  branch: string,
  baseBranch: string,
  commentId: string,
  input: unknown,
): Promise<CommentsFile> {
  const data = addCommentReplySchema.parse(input)
  const stored = await readConfig(repoPath)
  const scheduleAuto = stored?.autoApply === true
  const delaySeconds =
    typeof stored?.autoApplyDelaySeconds === 'number' && stored.autoApplyDelaySeconds >= 0
      ? stored.autoApplyDelaySeconds
      : 0
  const delayMs = scheduleAuto ? delaySeconds * 1000 : 0

  return mutateComments(repoPath, branch, baseBranch, (file) => {
    const index = file.comments.findIndex((c) => c.id === commentId)
    if (index === -1) {
      throw Object.assign(new Error(`Comment not found: ${commentId}`), { status: 404 })
    }
    const comment = file.comments[index]!
    const reply = {
      id: ulid(),
      role: 'reviewer' as const,
      body: data.body,
      createdAt: new Date().toISOString(),
    }
    comment.replies = [...(comment.replies ?? []), reply]
    reopenCommentForAgent(comment)
    queueForAutoApply(comment, scheduleAuto, delayMs)
  })
}

export async function updateCommentReply(
  repoPath: string,
  branch: string,
  baseBranch: string,
  commentId: string,
  replyId: string,
  input: unknown,
): Promise<CommentsFile> {
  const data = updateCommentReplySchema.parse(input)
  const stored = await readConfig(repoPath)
  const scheduleAuto = stored?.autoApply === true
  const delaySeconds =
    typeof stored?.autoApplyDelaySeconds === 'number' && stored.autoApplyDelaySeconds >= 0
      ? stored.autoApplyDelaySeconds
      : 0
  const delayMs = scheduleAuto ? delaySeconds * 1000 : 0

  return mutateComments(repoPath, branch, baseBranch, (file) => {
    const index = file.comments.findIndex((c) => c.id === commentId)
    if (index === -1) {
      throw Object.assign(new Error(`Comment not found: ${commentId}`), { status: 404 })
    }
    const comment = file.comments[index]!
    const replies = comment.replies ?? []
    const replyIndex = replies.findIndex((reply) => reply.id === replyId)
    if (replyIndex === -1) {
      throw Object.assign(new Error(`Reply not found: ${replyId}`), { status: 404 })
    }
    const reply = replies[replyIndex]!
    if (reply.role !== 'reviewer') {
      throw Object.assign(new Error('Only reviewer replies can be edited'), { status: 400 })
    }
    const nextReplies = [...replies]
    nextReplies[replyIndex] = { ...reply, body: data.body }
    comment.replies = nextReplies
    handoffThreadAfterReplyChange(comment, scheduleAuto, delayMs)
  })
}

export async function deleteCommentReply(
  repoPath: string,
  branch: string,
  baseBranch: string,
  commentId: string,
  replyId: string,
): Promise<CommentsFile> {
  return mutateComments(repoPath, branch, baseBranch, (file) => {
    const index = file.comments.findIndex((c) => c.id === commentId)
    if (index === -1) {
      throw Object.assign(new Error(`Comment not found: ${commentId}`), { status: 404 })
    }
    const comment = file.comments[index]!
    if (replyId === 'legacy-agent') {
      if (!comment.agentReply) {
        throw Object.assign(new Error(`Reply not found: ${replyId}`), { status: 404 })
      }
      delete comment.agentReply
      return
    }
    const replies = comment.replies ?? []
    const next = replies.filter((reply) => reply.id !== replyId)
    if (next.length === replies.length) {
      throw Object.assign(new Error(`Reply not found: ${replyId}`), { status: 404 })
    }
    comment.replies = next.length > 0 ? next : undefined
    if (comment.replies === undefined) {
      delete comment.replies
    }
  })
}

export async function updateComment(
  repoPath: string,
  branch: string,
  baseBranch: string,
  commentId: string,
  input: unknown,
): Promise<CommentsFile> {
  const data = updateCommentSchema.parse(input)
  const stored = data.body !== undefined ? await readConfig(repoPath) : null
  const scheduleAuto = stored?.autoApply === true
  const delaySeconds =
    typeof stored?.autoApplyDelaySeconds === 'number' && stored.autoApplyDelaySeconds >= 0
      ? stored.autoApplyDelaySeconds
      : 0
  const delayMs = scheduleAuto ? delaySeconds * 1000 : 0

  return mutateComments(repoPath, branch, baseBranch, (file) => {
    const index = file.comments.findIndex((c) => c.id === commentId)
    if (index === -1) {
      throw Object.assign(new Error(`Comment not found: ${commentId}`), { status: 404 })
    }
    const updated = applyCommentUpdate(file.comments[index]!, data)
    if (data.body !== undefined && scheduleAuto) {
      handoffThreadAfterReplyChange(updated, scheduleAuto, delayMs)
    }
    file.comments[index] = updated
  })
}

/**
 * Apply one patch to every listed comment in a single write. Sending a review
 * to an agent touches many comments at once, and one write keeps the file
 * consistent for anyone reading it.
 */
export async function updateComments(
  repoPath: string,
  branch: string,
  baseBranch: string,
  commentIds: string[],
  input: unknown,
): Promise<CommentsFile> {
  const data = updateCommentSchema.parse(input)
  const wanted = new Set(commentIds)

  return mutateComments(repoPath, branch, baseBranch, (file) => {
    const found = new Set<string>()
    file.comments = file.comments.map((comment) => {
      if (!wanted.has(comment.id)) return comment
      found.add(comment.id)
      return applyCommentUpdate(comment, data)
    })
    const missing = [...wanted].filter((id) => !found.has(id))
    if (missing.length > 0) {
      throw Object.assign(new Error(`Comments not found: ${missing.join(', ')}`), {
        status: 404,
      })
    }
  })
}

export async function deleteComment(
  repoPath: string,
  branch: string,
  baseBranch: string,
  commentId: string,
): Promise<CommentsFile> {
  return mutateComments(repoPath, branch, baseBranch, (file) => {
    file.comments = file.comments.filter((c) => c.id !== commentId)
  })
}

export async function upsertMessageEdit(
  repoPath: string,
  branch: string,
  baseBranch: string,
  commitSha: string,
  input: unknown,
): Promise<CommentsFile> {
  const data = upsertMessageEditSchema.parse(input)

  return mutateComments(repoPath, branch, baseBranch, (file) => {
    const edits = { ...(file.messageEdits ?? {}) }
    const current: MessageEdit = { ...(edits[commitSha] ?? {}) }

    if (data.subject === null) {
      delete current.subject
    } else if (data.subject !== undefined) {
      current.subject = data.subject
    }

    if (data.body === null) {
      delete current.body
    } else if (data.body !== undefined) {
      current.body = data.body
    }

    if (current.subject === undefined && current.body === undefined) {
      delete edits[commitSha]
    } else {
      edits[commitSha] = current
    }

    file.messageEdits = edits
  })
}

export async function setReviewed(
  repoPath: string,
  branch: string,
  baseBranch: string,
  commitSha: string,
  input: unknown,
): Promise<CommentsFile> {
  const data = setReviewedSchema.parse(input)

  return mutateComments(repoPath, branch, baseBranch, (file) => {
    const set = new Set(file.reviewedShas ?? [])
    if (data.reviewed) {
      set.add(commitSha)
    } else {
      set.delete(commitSha)
    }
    file.reviewedShas = [...set]
  })
}

export type ActiveReview = {
  config: ReviewConfig
  file: CommentsFile
}

/** Config plus the comments file for the branch currently under review. */
export async function readActiveReview(repoPath: string): Promise<ActiveReview> {
  const config = await readConfig(repoPath)
  if (!isConfigReady(config)) {
    throw Object.assign(
      new Error(
        'No review configured for this repo. Choose a review branch and a base branch in branch-review first.',
      ),
      { status: 400 },
    )
  }
  const file = await readComments(repoPath, config.reviewBranch, config.baseBranch)
  return { config, file }
}
