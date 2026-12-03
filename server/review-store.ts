import { mkdir, readFile, writeFile, access } from 'node:fs/promises'
import path from 'node:path'
import { ulid } from 'ulid'
import {
  branchExists,
  detectDefaultBranch,
  findLocalBranchByTip,
  resolveCommitish,
} from './git.js'
import {
  commentsFileSchema,
  configSchema,
  createCommentSchema,
  storedConfigSchema,
  updateCommentSchema,
  setReviewedSchema,
  upsertMessageEditSchema,
  type Comment,
  type CommentsFile,
  type MessageEdit,
  type ReviewConfig,
} from './schema.js'

export type StoredConfig = {
  baseBranch: string
  reviewBranch?: string
  reviewTipSha?: string
  baseTipSha?: string
  [key: string]: unknown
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

function commentsPath(repoPath: string, branch: string): string {
  return path.join(reviewRoot(repoPath), 'comments', `${branchSlug(branch)}.json`)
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
  let reviewBranch =
    typeof config.reviewBranch === 'string' ? config.reviewBranch : undefined
  let baseBranch = config.baseBranch
  let reviewTipSha =
    typeof config.reviewTipSha === 'string' ? config.reviewTipSha : undefined
  let baseTipSha = typeof config.baseTipSha === 'string' ? config.baseTipSha : undefined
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

  if (reviewBranch) {
    try {
      const tip = await resolveCommitish(repoPath, reviewBranch)
      if (tip !== reviewTipSha) {
        reviewTipSha = tip
        changed = true
      }
    } catch {
      /* leave the prior tip */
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

  const next: StoredConfig = {
    ...config,
    baseBranch,
    ...(reviewTipSha ? { reviewTipSha } : {}),
    ...(baseTipSha ? { baseTipSha } : {}),
  }
  if (reviewBranch) next.reviewBranch = reviewBranch
  else delete next.reviewBranch
  if (!reviewTipSha) delete next.reviewTipSha
  if (!baseTipSha) delete next.baseTipSha

  if (changed) {
    await ensureReviewDir(repoPath)
    await writeFile(configPath(repoPath), `${JSON.stringify(next, null, 2)}\n`, 'utf8')
  }
  return next
}

export async function readConfig(repoPath: string): Promise<StoredConfig | null> {
  try {
    const raw = await readFile(configPath(repoPath), 'utf8')
    const parsed = storedConfigSchema.parse(JSON.parse(raw)) as StoredConfig
    return await sanitizeConfig(repoPath, parsed)
  } catch {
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
  const stored = {
    ...parsed,
    ...(reviewTipSha ? { reviewTipSha } : {}),
    ...(baseTipSha ? { baseTipSha } : {}),
  }
  await writeFile(configPath(repoPath), `${JSON.stringify(stored, null, 2)}\n`, 'utf8')
  return parsed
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
  try {
    const raw = await readFile(commentsPath(repoPath, branch), 'utf8')
    return commentsFileSchema.parse(migrateLegacyLineRange(JSON.parse(raw)))
  } catch {
    return emptyCommentsFile(branch, baseBranch)
  }
}

async function writeCommentsFile(repoPath: string, file: CommentsFile): Promise<CommentsFile> {
  await ensureReviewDir(repoPath)
  const parsed = commentsFileSchema.parse({
    ...file,
    updatedAt: new Date().toISOString(),
  })
  await writeFile(
    commentsPath(repoPath, parsed.branch),
    `${JSON.stringify(parsed, null, 2)}\n`,
    'utf8',
  )
  return parsed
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
  const file = await readComments(repoPath, branch, baseBranch)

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
    if (data.startLine !== undefined && data.startLine !== data.line) {
      comment.startLine = data.startLine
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

  file.baseBranch = baseBranch
  file.branch = branch
  file.comments.push(comment)
  return writeCommentsFile(repoPath, file)
}

export async function updateComment(
  repoPath: string,
  branch: string,
  baseBranch: string,
  commentId: string,
  input: unknown,
): Promise<CommentsFile> {
  const data = updateCommentSchema.parse(input)
  const file = await readComments(repoPath, branch, baseBranch)
  const index = file.comments.findIndex((c) => c.id === commentId)
  if (index === -1) {
    throw Object.assign(new Error(`Comment not found: ${commentId}`), { status: 404 })
  }
  const existing = file.comments[index]!
  const next: Comment = { ...existing }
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
    }
  }
  file.comments[index] = next
  file.baseBranch = baseBranch
  file.branch = branch
  return writeCommentsFile(repoPath, file)
}

export async function deleteComment(
  repoPath: string,
  branch: string,
  baseBranch: string,
  commentId: string,
): Promise<CommentsFile> {
  const file = await readComments(repoPath, branch, baseBranch)
  file.comments = file.comments.filter((c) => c.id !== commentId)
  file.baseBranch = baseBranch
  file.branch = branch
  return writeCommentsFile(repoPath, file)
}

export async function upsertMessageEdit(
  repoPath: string,
  branch: string,
  baseBranch: string,
  commitSha: string,
  input: unknown,
): Promise<CommentsFile> {
  const data = upsertMessageEditSchema.parse(input)
  const file = await readComments(repoPath, branch, baseBranch)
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
  file.baseBranch = baseBranch
  file.branch = branch
  return writeCommentsFile(repoPath, file)
}

export async function setReviewed(
  repoPath: string,
  branch: string,
  baseBranch: string,
  commitSha: string,
  input: unknown,
): Promise<CommentsFile> {
  const data = setReviewedSchema.parse(input)
  const file = await readComments(repoPath, branch, baseBranch)
  const set = new Set(file.reviewedShas ?? [])
  if (data.reviewed) {
    set.add(commitSha)
  } else {
    set.delete(commitSha)
  }
  file.reviewedShas = [...set]
  file.baseBranch = baseBranch
  file.branch = branch
  return writeCommentsFile(repoPath, file)
}
