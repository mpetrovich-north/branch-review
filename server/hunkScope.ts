/**
 * Finds the declaration that encloses each diff hunk, so a hunk can show its
 * method, function, or class above the code.
 *
 * The search walks back from the first line of a hunk through the file's text,
 * using indentation, and returns the nearest enclosing declaration. The
 * declaration is copied as written in the source, including its signature.
 *
 * Like `structuralDiff.ts`, it works for Python and brace languages without a
 * parser, so a guess can be wrong for unusual layouts. A hunk with no
 * enclosing declaration still gets a `gap` row, without a signature.
 */

import type { DiffGap, DiffLine } from './git.js'

/** Statements that open a block but do not declare a named scope. */
const CONTROL_FLOW =
  /^(?:if|else|elif|for|while|do|switch|case|try|catch|finally|with|except|match|when|return|throw|break|continue|yield|await|new|import|lock|loop|select)\b/

/** Lines that close a block or continue an expression. They never open a scope. */
const NOT_A_SCOPE_START = /^(?:\/\/|\/\*|\*|@|#|\}|\)|\]|<|\.|-|\+)/

const DECLARATION_KEYWORD =
  /^(?:(?:export|default|public|private|protected|static|abstract|async|override|final|readonly|pub)\s+)*(?:function|def|func|fn|class|interface|struct|enum|impl|trait|object|record|module|namespace|type|const|let|var)\b/

/** Keyword declarations end with a block, a Python colon, an open paren, or an arrow. */
const DECLARATION_END = /(?:[{:(]|=>)$/

/** Brace-style method such as `async load(id: string): Promise<Item> {`. */
const METHOD_SIGNATURE =
  /^(?:(?:public|private|protected|static|async|override|final|readonly|get|set)\s+)*\*?[\w$]+\s*(?:<[^>]*>)?\s*\(.*\)\s*(?::\s*[^=]+)?\{$/

/** Start of a brace-style method whose parameters wrap, such as `async load(`. */
const METHOD_OPEN =
  /^(?:(?:public|private|protected|static|async|override|final|readonly|get|set)\s+)*\*?[\w$]+\s*(?:<[^>]*>)?\s*\($/

/** A signature ends at the token that opens its body. */
const SIGNATURE_END = /(?:[{:]|=>)$/

/** Signatures that wrap past this many lines show only their first line. */
const MAX_SIGNATURE_LINES = 6

const HUNK_HEADER = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/

/** One hunk's position in both files, from its `@@` header. */
type HunkSpan = {
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
}

/** A declaration's source lines, starting at `lineIndex` (0-based). */
export type Declaration = {
  lineIndex: number
  lines: string[]
}

function isDeclaration(trimmed: string): boolean {
  if (CONTROL_FLOW.test(trimmed)) return false
  if (DECLARATION_KEYWORD.test(trimmed)) return DECLARATION_END.test(trimmed)
  return METHOD_SIGNATURE.test(trimmed) || METHOD_OPEN.test(trimmed)
}

function leadingWidth(text: string): number {
  return text.length - text.trimStart().length
}

/**
 * Returns the source lines of a declaration, from its first line through the
 * line that opens its body. Returns only the first line when the signature
 * does not close within `MAX_SIGNATURE_LINES`.
 */
function signatureLines(lines: string[], start: number): string[] {
  const found: string[] = []
  for (let idx = start; idx < lines.length && found.length < MAX_SIGNATURE_LINES; idx++) {
    const text = lines[idx]!
    found.push(text)
    if (SIGNATURE_END.test(text.trimEnd())) return found
  }
  return [lines[start]!]
}

/** Returns the declaration that encloses `lines[lineIndex]`, or null when none is found. */
export function enclosingDeclaration(lines: string[], lineIndex: number): Declaration | null {
  let limit = Infinity
  for (let idx = Math.min(lineIndex, lines.length - 1); idx >= 0; idx--) {
    const text = lines[idx]!
    const trimmed = text.trim()
    if (trimmed === '' || NOT_A_SCOPE_START.test(trimmed)) continue
    const indent = leadingWidth(text)
    if (indent >= limit) continue
    limit = indent
    if (isDeclaration(trimmed)) {
      return { lineIndex: idx, lines: signatureLines(lines, idx) }
    }
  }
  return null
}

/** Every hunk in the file, read from its `@@` header. */
function hunkSpans(lines: DiffLine[]): HunkSpan[] {
  const spans: HunkSpan[] = []
  for (const line of lines) {
    const header = line.type === 'meta' ? HUNK_HEADER.exec(line.content) : null
    if (!header) continue
    spans.push({
      oldStart: Number(header[1]),
      oldCount: Number(header[2] ?? 1),
      newStart: Number(header[3]),
      newCount: Number(header[4] ?? 1),
    })
  }
  return spans
}

/**
 * Line numbers of a new-side line. Lines outside every hunk are unchanged, so
 * the old number is the new number shifted by the net size of the hunks above
 * it. A line inside a hunk has no old number here, so `oldLine` is null.
 */
function newSideNumbers(
  newLine: number,
  spans: HunkSpan[],
): { oldLine: number | null; newLine: number } {
  let shift = 0
  for (const span of spans) {
    const newEnd = span.newCount > 0 ? span.newStart + span.newCount - 1 : span.newStart
    if (span.newCount > 0 && newLine >= span.newStart && newLine <= newEnd) {
      return { oldLine: null, newLine }
    }
    if (newEnd < newLine) shift += span.oldCount - span.newCount
  }
  return { oldLine: newLine + shift, newLine }
}

/** The rows that show a hunk's enclosing declaration: its signature lines. */
function scopeRows(declaration: Declaration, spans: HunkSpan[]): DiffLine[] {
  return declaration.lines.map((text, offset) => {
    const numbers = newSideNumbers(declaration.lineIndex + offset + 1, spans)
    return { type: 'meta', content: text, ...numbers, kind: 'scope' }
  })
}

/**
 * Returns the declaration that encloses the hunk starting at `hunkStart`
 * (a new-file line number). The search starts on the line above the hunk, so a
 * signature that the hunk already shows is not repeated. Returns null when the
 * signature wraps into the hunk.
 */
function declarationAbove(fileLines: string[], hunkStart: number): Declaration | null {
  const declaration = enclosingDeclaration(fileLines, hunkStart - 2)
  if (declaration === null) return null
  const lastSignatureLine = declaration.lineIndex + declaration.lines.length
  return lastSignatureLine < hunkStart ? declaration : null
}

function gapRow(gap: DiffGap): DiffLine {
  return { type: 'meta', content: '', oldLine: null, newLine: null, kind: 'gap', gap }
}

/**
 * Replaces each `@@` header with a `gap` row, which marks the unchanged lines
 * hidden above the hunk, followed by the signature of the declaration that
 * encloses the hunk. A final `gap` row marks the lines hidden after the last
 * hunk. A header with no hidden lines above its hunk is removed.
 *
 * `fileLines` is the text of the new side of the file, without a final empty
 * line. Gap sizes come from the numbers on the diff rows, not from the `@@`
 * headers, because the structural diff writes its own headers.
 */
export function withHunkScopes(lines: DiffLine[], fileLines: string[]): DiffLine[] {
  const spans = hunkSpans(lines)
  const out: DiffLine[] = []
  let lastOld = 0
  let lastNew = 0
  // True when the last row seen has both an old and a new number, so the two
  // files are in step and a hidden line's old number is its new number + shift.
  let inStep = true

  for (let idx = 0; idx < lines.length; idx++) {
    const line = lines[idx]!
    const isHeader = line.type === 'meta' && HUNK_HEADER.test(line.content)
    if (!isHeader) {
      out.push(line)
      if (line.type !== 'meta') {
        if (line.oldLine !== null) lastOld = line.oldLine
        if (line.newLine !== null) lastNew = line.newLine
        inStep = line.oldLine !== null && line.newLine !== null
      }
      continue
    }

    const first = lines[idx + 1]
    if (!first || first.type === 'meta') {
      out.push(line)
      continue
    }
    const hiddenCount =
      first.oldLine !== null
        ? first.oldLine - lastOld - 1
        : first.newLine !== null
          ? first.newLine - lastNew - 1
          : 0
    if (!inStep || hiddenCount <= 0) continue

    const gap: DiffGap = {
      from: lastNew + 1,
      to: lastNew + hiddenCount,
      oldShift: lastOld - lastNew,
    }
    out.push(gapRow(gap))
    const declaration = declarationAbove(fileLines, gap.to + 1)
    if (declaration !== null) out.push(...scopeRows(declaration, spans))
  }

  if (inStep && lastNew > 0 && lastNew < fileLines.length) {
    out.push(
      gapRow({
        from: lastNew + 1,
        to: fileLines.length,
        oldShift: lastOld - lastNew,
        trailing: true,
      }),
    )
  }
  return out
}
