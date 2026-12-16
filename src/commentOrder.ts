import { isCommentResolved } from './comments'
import { hideWhitespaceOnlyChanges } from './whitespaceDiff'
import type { DiffFile, FileComment, LineComment, LineType } from './types'

/**
 * First unresolved comment of a file in display order: file comments, then
 * line comments by diff position. Matches the comments the sidebar badge counts.
 */
export function findFirstOpenCommentId(
  file: DiffFile,
  fileComments: FileComment[],
  lineComments: LineComment[],
  showWhitespace: boolean,
): string | undefined {
  const openFileComments = fileComments.filter((c) => !isCommentResolved(c))
  const openLineComments = lineComments.filter((c) => !isCommentResolved(c))
  const ids = orderedOpenCommentIdsForFile(
    file,
    openFileComments,
    openLineComments,
    showWhitespace,
  )
  const firstId = ids[0]
  return firstId
}

/** Open file then line comments for one path, in visual order. */
export function orderedOpenCommentIdsForFile(
  file: DiffFile,
  fileComments: FileComment[],
  lineComments: LineComment[],
  showWhitespace: boolean,
): string[] {
  const lines = showWhitespace ? file.lines : hideWhitespaceOnlyChanges(file.lines)
  const openFileIds = fileComments.map((c) => c.id)
  const openLine = lineComments
  const orderedLineIds: string[] = []
  const seen = new Set<string>()
  for (let i = 0; i < lines.length; i++) {
    for (const c of openLine) {
      if (seen.has(c.id)) continue
      if (!isCommentAnchorRow(c, file.path, lines, i)) continue
      orderedLineIds.push(c.id)
      seen.add(c.id)
    }
  }
  for (const c of openLine) {
    if (!seen.has(c.id)) orderedLineIds.push(c.id)
  }
  return [...openFileIds, ...orderedLineIds]
}

export function isLineInCommentRange(
  comment: LineComment,
  filePath: string,
  line: DiffFile['lines'][number],
): boolean {
  if (comment.path !== filePath) return false
  if (comment.lineType !== line.type) return false
  const n = lineNumberFor(line)
  if (n === null) return false
  return n >= commentStartLine(comment) && n <= comment.line
}

/**
 * True for the last display row that belongs to this comment's line range.
 * Prefer this over line-number equality so the thread sits under the bottom
 * of the highlighted block even if line numbers are unusual.
 */
export function isCommentAnchorRow(
  comment: LineComment,
  filePath: string,
  lines: DiffFile['lines'],
  idx: number,
): boolean {
  if (comment.path !== filePath) return false
  const line = lines[idx]
  if (!line) return false
  if (comment.startLineType !== undefined && comment.startLineType !== comment.lineType) {
    return matchesLineEndpoint(line, comment.lineType, comment.line)
  }
  if (!isLineInCommentRange(comment, filePath, line)) return false
  for (let j = idx + 1; j < lines.length; j++) {
    const later = lines[j]
    if (!later || later.type === 'meta') continue
    if (isLineInCommentRange(comment, filePath, later)) return false
    // Contiguous same-type ranges never resume after a gap of other lines.
    if (isCommentableLine(later)) break
  }
  return true
}

export function lineNumberFor(line: DiffFile['lines'][number]): number | null {
  if (line.type === 'removed') return line.oldLine
  if (line.type === 'added' || line.type === 'unchanged') return line.newLine
  return null
}

export function commentStartLine(comment: LineComment): number {
  if (comment.startLine !== undefined) return comment.startLine
  // Recover multi-line extent when startLine was omitted but snippet has N lines.
  if (comment.snippet) {
    const extraLines = comment.snippet.split('\n').length - 1
    if (extraLines > 0) return Math.max(1, comment.line - extraLines)
  }
  return comment.line
}

export function isCommentableLine(
  line: DiffFile['lines'][number],
): line is DiffFile['lines'][number] & { type: LineType } {
  return line.type === 'added' || line.type === 'removed' || line.type === 'unchanged'
}

export function matchesLineEndpoint(
  line: DiffFile['lines'][number] | undefined,
  targetType: LineType,
  targetLineNo: number,
): boolean {
  if (!line || !isCommentableLine(line) || line.type !== targetType) return false
  const lineNo = lineNumberFor(line)
  return lineNo === targetLineNo
}
