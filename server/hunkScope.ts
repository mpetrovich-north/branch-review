/**
 * Finds the declaration that encloses each diff hunk, so a hunk can show its
 * method, function, or class above the code.
 *
 * The search walks back from the first line of a hunk through the file's text,
 * using indentation, and returns the nearest enclosing declaration. The
 * declaration is copied as written in the source, including its signature.
 *
 * Like `structuralDiff.ts`, it works for Python and brace languages without a
 * parser, so a guess can be wrong for unusual layouts. Callers keep the `@@`
 * header when no declaration is found.
 */

import type { DiffLine } from './git.js'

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

/** The rows that replace one hunk's `@@` header: the declaration's signature lines. */
function scopeRows(
  declaration: Declaration,
  side: 'old' | 'new',
  spans: HunkSpan[],
): DiffLine[] {
  return declaration.lines.map((text, offset) => {
    const lineNo = declaration.lineIndex + offset + 1
    const numbers =
      side === 'old'
        ? { oldLine: lineNo, newLine: null }
        : newSideNumbers(lineNo, spans)
    return { type: 'meta', content: text, ...numbers, kind: 'scope' }
  })
}

/**
 * Replaces each `@@` header with the declaration that encloses its hunk.
 * `fileLines` is the full text of one side of the file: the new side for most
 * files, the old side for deleted files. The hunk's start line is read from
 * that same side. Headers with no enclosing declaration are kept as they are.
 */
export function withHunkScopes(
  lines: DiffLine[],
  fileLines: string[],
  side: 'old' | 'new',
): DiffLine[] {
  const spans = hunkSpans(lines)
  return lines.flatMap((line) => {
    const header = line.type === 'meta' ? HUNK_HEADER.exec(line.content) : null
    if (!header) return [line]
    const startLine = Number(side === 'old' ? header[1] : header[3])
    const declaration = enclosingDeclaration(fileLines, startLine - 1)
    if (declaration === null) return [line]
    return scopeRows(declaration, side, spans)
  })
}
