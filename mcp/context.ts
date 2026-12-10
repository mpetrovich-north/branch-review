import {
  getCommitDiff,
  getCommitMessage,
  type DiffFile,
  type DiffLine,
} from '../server/git.js'
import type { Comment, LineType } from '../server/schema.js'
import { commentLocation, formatDiffLines, shortSha } from './format.js'

export const DEFAULT_CONTEXT_LINES = 12

/** Soft cap so a huge commit does not blow the agent prompt. */
export const APPLY_DIFF_CHAR_LIMIT = 100_000

export type CommentContext = {
  comment: Comment
  /** Diff for the commented file within its commit, or null when not found. */
  file: DiffFile | null
  /**
   * Diff lines for the agent. Line comments get a sliced hunk. File comments
   * get the whole file diff. Commit comments leave this empty and use `files`.
   */
  hunk: DiffLine[]
  /** Every file in the commit diff (commit comments), or the one matched file. */
  files: DiffFile[]
  /** The commit is no longer reachable, which happens after a rebase or amend. */
  commitMissing: boolean
  commitSubject: string | null
  commitBody: string | null
}

function sideOf(lineType: LineType): 'old' | 'new' {
  return lineType === 'removed' ? 'old' : 'new'
}

function lineNumber(line: DiffLine, side: 'old' | 'new'): number | null {
  return side === 'old' ? line.oldLine : line.newLine
}

/** Drops hidden gap rows so full-file / full-commit prompts stay smaller. */
function linesForAgent(lines: DiffLine[]): DiffLine[] {
  return lines.filter((line) => line.kind !== 'gap')
}

function emptyContext(
  comment: Comment,
  commitMissing: boolean,
  message: { subject: string; body: string } | null = null,
): CommentContext {
  return {
    comment,
    file: null,
    hunk: [],
    files: [],
    commitMissing,
    commitSubject: message?.subject ?? null,
    commitBody: message?.body ?? null,
  }
}

/**
 * Locate the commented lines inside the commit diff and widen the slice by
 * `contextLines` on both sides so the agent sees why the comment was made.
 */
export function sliceHunk(
  file: DiffFile,
  comment: Extract<Comment, { kind: 'line' }>,
  contextLines: number,
): DiffLine[] {
  const startType = comment.startLineType ?? comment.lineType
  const startLine = comment.startLine ?? comment.line
  const startSide = sideOf(startType)
  const endSide = sideOf(comment.lineType)

  let first: number | undefined
  let last: number | undefined

  if (startType !== comment.lineType) {
    const startIdx = file.lines.findIndex(
      (line) => line.type === startType && lineNumber(line, startSide) === startLine,
    )
    const endIdx = file.lines.findIndex(
      (line) => line.type === comment.lineType && lineNumber(line, endSide) === comment.line,
    )
    if (startIdx !== -1 && endIdx !== -1) {
      first = Math.min(startIdx, endIdx)
      last = Math.max(startIdx, endIdx)
    } else if (endIdx !== -1) {
      first = endIdx
      last = endIdx
    } else if (startIdx !== -1) {
      first = startIdx
      last = startIdx
    }
  } else {
    const covered: number[] = []
    file.lines.forEach((line, index) => {
      const number = lineNumber(line, endSide)
      if (number !== null && number >= startLine && number <= comment.line) {
        covered.push(index)
      }
    })
    first = covered[0]
    last = covered[covered.length - 1]
  }

  if (first === undefined || last === undefined) return []

  const from = Math.max(0, first - contextLines)
  const to = Math.min(file.lines.length, last + contextLines + 1)
  return file.lines.slice(from, to)
}

function formatFileDiff(file: DiffFile): string {
  const header = [`--- ${file.oldPath ?? file.path}`, `+++ ${file.path}`, `status: ${file.status}`]
  if (file.oldPath && file.oldPath !== file.path) {
    header.push(`renamed from: ${file.oldPath}`)
  }
  const body = formatDiffLines(linesForAgent(file.lines))
  return [...header, body].join('\n')
}

/** Renders one or more file diffs for an agent, without commit metadata. */
export function formatFilesDiffText(files: DiffFile[]): string {
  return files.map(formatFileDiff).join('\n\n')
}

/**
 * Renders commit metadata and the relevant diff for an apply / ask prompt.
 * Truncates oversized diffs and lists the files that were present.
 */
export function formatCommentContextText(context: CommentContext): string {
  const { comment } = context
  const header: string[] = [`Commit: ${comment.commitSha}`]
  if (context.commitSubject) {
    header.push(`Subject: ${context.commitSubject}`)
  }
  header.push(`Location: ${commentLocation(comment)}`)
  if (comment.kind === 'line' && comment.snippet) {
    header.push(`Commented line: ${comment.snippet.trim()}`)
  }
  if (context.commitBody) {
    header.push('', context.commitBody)
  }

  if (context.commitMissing) {
    return [
      ...header,
      '',
      `Commit ${shortSha(comment.commitSha)} is no longer in the repository, so there is no diff to show. ` +
        'It was probably rebased or amended after the comment was written. The comment body still applies.',
    ].join('\n')
  }

  let diffText: string
  if (comment.kind === 'commit') {
    if (context.files.length === 0) {
      diffText = '(This commit has no file diff to show.)'
    } else {
      diffText = formatFilesDiffText(context.files)
    }
  } else if (context.hunk.length > 0) {
    const path = context.file?.path ?? comment.path
    const status = context.file ? ` (${context.file.status})` : ''
    diffText = [`File: ${path}${status}`, formatDiffLines(linesForAgent(context.hunk))].join('\n')
  } else if (context.file) {
    diffText = formatFileDiff(context.file)
  } else if (comment.kind === 'line' || comment.kind === 'file') {
    diffText =
      `${comment.path} is not part of commit ${shortSha(comment.commitSha)} any more, so there is no diff to show.`
  } else {
    diffText = '(Diff unavailable — follow the comment text.)'
  }

  if (diffText.length > APPLY_DIFF_CHAR_LIMIT) {
    const fileList =
      context.files.length > 0
        ? context.files.map((file) => `- ${file.path} (${file.status})`).join('\n')
        : '(no file list)'
    diffText =
      diffText.slice(0, APPLY_DIFF_CHAR_LIMIT) +
      `\n\n(Diff truncated at ${APPLY_DIFF_CHAR_LIMIT} characters.)\nFiles in commit:\n${fileList}`
  }

  return [...header, '', diffText].join('\n')
}

export async function buildCommentContext(
  repoPath: string,
  comment: Comment,
  contextLines: number = DEFAULT_CONTEXT_LINES,
): Promise<CommentContext> {
  let files: DiffFile[]
  let message: { subject: string; body: string } | null
  try {
    ;[files, message] = await Promise.all([
      getCommitDiff(repoPath, comment.commitSha),
      getCommitMessage(repoPath, comment.commitSha),
    ])
  } catch {
    // Rebasing or amending leaves comments pointing at commits that are gone.
    return emptyContext(comment, true)
  }

  if (comment.kind === 'commit') {
    return {
      comment,
      file: null,
      hunk: [],
      files,
      commitMissing: false,
      commitSubject: message?.subject ?? null,
      commitBody: message?.body ?? null,
    }
  }

  const file = files.find((candidate) => candidate.path === comment.path) ?? null
  if (file === null) {
    return {
      ...emptyContext(comment, false, message),
    }
  }

  if (comment.kind === 'file') {
    return {
      comment,
      file,
      hunk: linesForAgent(file.lines),
      files: [file],
      commitMissing: false,
      commitSubject: message?.subject ?? null,
      commitBody: message?.body ?? null,
    }
  }

  return {
    comment,
    file,
    hunk: sliceHunk(file, comment, contextLines),
    files: [file],
    commitMissing: false,
    commitSubject: message?.subject ?? null,
    commitBody: message?.body ?? null,
  }
}
