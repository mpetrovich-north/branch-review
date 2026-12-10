import { getCommitDiff, type DiffFile, type DiffLine } from '../git.js'
import type { Comment } from '../schema.js'

type LineComment = Extract<Comment, { kind: 'line' }>
type LineAnchorPatch = {
  line: number
  startLine?: number
  snippet: string
}

type LineType = LineComment['lineType']

function lineNumberFor(row: DiffLine, lineType: LineType): number | null {
  if (row.type === 'meta') return null
  if (lineType === 'added' && row.type === 'added') return row.newLine
  if (lineType === 'removed' && row.type === 'removed') return row.oldLine
  if (lineType === 'unchanged' && row.type === 'unchanged') return row.newLine ?? row.oldLine
  return null
}

/** Search strings, longest first, so a fixup that changes wording still matches stable tokens. */
export function searchNeedlesForLineComment(comment: LineComment): string[] {
  const fromSnippet = (comment.snippet ?? '')
    .split('\n')
    .map((text: string) => text.trim())
    .filter(Boolean)
  const sorted = [...fromSnippet].sort((a, b) => b.length - a.length)
  const tokens: string[] = []
  for (const line of fromSnippet) {
    for (const match of line.matchAll(/[A-Za-z_][A-Za-z0-9_]*/g)) {
      if (match[0].length >= 8) {
        tokens.push(match[0])
      }
    }
  }
  return [...new Set([...sorted, ...tokens])]
}

export function anchorLineCommentInFile(
  file: DiffFile,
  comment: LineComment,
): LineAnchorPatch | null {
  const needles = searchNeedlesForLineComment(comment)
  for (const needle of needles) {
    const hit = findNeedleInFile(
      file,
      comment.lineType,
      needle,
      commentSnippetLineCount(comment),
    )
    if (hit) {
      return hit
    }
  }
  return null
}

function findNeedleInFile(
  file: DiffFile,
  lineType: LineType,
  needle: string,
  snippetLineCount: number,
): LineAnchorPatch | null {
  const trimmedNeedle = needle.trim()
  for (let index = 0; index < file.lines.length; index++) {
    const row = file.lines[index]!
    const lineNo = lineNumberFor(row, lineType)
    if (lineNo === null) continue
    if (!row.content.includes(trimmedNeedle) && row.content.trim() !== trimmedNeedle) {
      continue
    }

    const startLine = lineNo
    let endLine = lineNo
    const snippetParts = [row.content]

    for (let nextIndex = index + 1; nextIndex < file.lines.length; nextIndex++) {
      const nextRow = file.lines[nextIndex]!
      const nextNo = lineNumberFor(nextRow, lineType)
      if (nextNo === null || nextRow.type !== row.type) {
        break
      }
      if (lineType === 'added' && nextNo !== endLine + 1) {
        break
      }
      snippetParts.push(nextRow.content)
      endLine = nextNo
      if (snippetParts.length >= (snippetLineCount || 2)) {
        break
      }
    }

    const patch: LineAnchorPatch = {
      line: endLine,
      snippet: snippetParts.join('\n'),
    }
    if (startLine !== endLine) {
      patch.startLine = startLine
    }
    return patch
  }
  return null
}

function commentSnippetLineCount(comment: LineComment): number {
  if (!comment.snippet) return 0
  return comment.snippet.split('\n').length
}

/** Re-locates line comments after history rewrite (e.g. fixup fold). */
export async function reanchorLineCommentsOnCommits(
  repoPath: string,
  commitShas: Set<string>,
  comments: Comment[],
): Promise<Map<string, LineComment>> {
  const patches = new Map<string, LineComment>()
  for (const comment of comments) {
    if (comment.kind !== 'line') continue
    if (!commitShas.has(comment.commitSha)) continue

    const files = await getCommitDiff(repoPath, comment.commitSha, {
      strategy: 'structural',
      path: comment.path,
    })
    const file = files.find((entry) => entry.path === comment.path)
    if (!file) continue

    const patch = anchorLineCommentInFile(file, comment)
    if (!patch) continue

    const sameLine = patch.line === comment.line
    const sameStart =
      (patch.startLine ?? patch.line) === (comment.startLine ?? comment.line)
    if (sameLine && sameStart && patch.snippet === comment.snippet) {
      continue
    }

    const next: LineComment = { ...comment, ...patch }
    if (patch.startLine === undefined) {
      delete next.startLine
      delete next.startLineType
    } else if (comment.startLineType !== undefined && comment.startLineType !== comment.lineType) {
      delete next.startLineType
    }
    patches.set(comment.id, next)
  }
  return patches
}