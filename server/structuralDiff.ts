/**
 * Structure-aware line diff.
 *
 * A plain line diff cannot pair `def build(a):` with a rewritten multi-line
 * `def build(\n    a,\n    b,\n):` because the two share no line. This differ
 * first splits both texts into blocks (a declaration plus everything nested
 * under it), pairs blocks that declare the same name, and only line-diffs
 * inside paired blocks and between them. A block with no counterpart is a pure
 * addition or deletion.
 *
 * Blocks come from indentation and declaration keywords, so it works for
 * Python and for brace languages without needing a parser.
 */

export type StructuralDiffLine = {
  type: 'added' | 'removed' | 'unchanged' | 'meta'
  content: string
  oldLine: number | null
  newLine: number | null
}

type Op = { kind: 'equal' | 'delete' | 'insert'; text: string }

type Chunk = {
  lines: string[]
  /**
   * Leading comment/decorator lines, the header line, and any signature lines
   * that continue an open bracket. These are line-diffed; the rest is nested.
   */
  headCount: number
  key: string
}

const CONTEXT_LINES = 3
/** Above this edit distance, give up on aligning and replace the whole run. */
const MAX_EDITS = 4000
const MAX_DEPTH = 12
/** Blank runs get a key no other block shares, so they never anchor a pairing. */
let blankRuns = 0
function nextBlankKey(): string {
  blankRuns += 1
  return `\u0000blank:${blankRuns}`
}

const DECLARATION =
  /^(?:export\s+)?(?:default\s+)?(?:async\s+)?(?:(?:public|private|protected|static|abstract|pub)\s+)*(def|class|function\*?|interface|type|enum|struct|trait|impl|fn|func|const|let|var)\s+([A-Za-z_$][\w$]*)/

function indentOf(line: string): number {
  let width = 0
  for (const ch of line) {
    if (ch === ' ') width += 1
    else if (ch === '\t') width += 4
    else break
  }
  return width
}

function isBlank(line: string): boolean {
  return line.trim() === ''
}

/** Closing brackets and `else`-style continuations belong to the block before them. */
function isCloser(line: string): boolean {
  return /^\s*[)\]}]/.test(line) || /^\s*(elif|else|except|finally|catch)\b/.test(line)
}

function isCommentOrDecorator(line: string): boolean {
  return /^\s*(#|\/\/|\/\*|\*|@)/.test(line)
}

/** Comment and decorator lines lead the next block; ` * x` lines may be one column deeper. */
function isLeadComment(line: string, base: number): boolean {
  if (!isCommentOrDecorator(line)) return false
  return indentOf(line) <= base + (/^\s*\*/.test(line) ? 1 : 0)
}

/** Net count of opened `(` and `[` on a line, ignoring string literals. */
function bracketDepth(line: string): number {
  const bare = line.replace(/(["'`])(?:\\.|(?!\1).)*\1/g, '')
  let depth = 0
  for (const ch of bare) {
    if (ch === '(' || ch === '[') depth += 1
    else if (ch === ')' || ch === ']') depth -= 1
  }
  return depth
}

/**
 * Number of lines in the header starting at `start`: one, unless the line ends
 * with an open bracket, in which case it runs through the matching close.
 */
function headerLength(lines: string[], start: number): number {
  if (!/[(\[]\s*$/.test(lines[start]!)) return 1
  let depth = bracketDepth(lines[start]!)
  let end = start + 1
  while (end < lines.length && depth > 0) {
    depth += bracketDepth(lines[end]!)
    end += 1
  }
  return depth <= 0 ? end - start : 1
}

function chunkKey(header: string): string {
  const trimmed = header.trim()
  const match = DECLARATION.exec(trimmed)
  return match ? `${match[1]}:${match[2]}` : trimmed
}

function splitChunks(lines: string[]): Chunk[] {
  const body = lines.filter((line) => !isBlank(line) && !isCloser(line))
  if (body.length === 0) return []
  const base = Math.min(...body.map(indentOf))

  const chunks: Chunk[] = []
  let current: Chunk | null = null
  let i = 0
  while (i < lines.length) {
    let j = i
    while (j < lines.length) {
      const line = lines[j]!
      if (isBlank(line)) {
        j += 1
      } else if (isLeadComment(line, base)) {
        // A decorator such as `@pytest.mark.parametrize(` spans to its closing bracket.
        j += line.trimStart().startsWith('@') ? headerLength(lines, j) : 1
      } else {
        break
      }
    }
    let run = lines.slice(i, j)
    const reachedEnd = j >= lines.length
    const line = reachedEnd ? '' : lines[j]!
    const startsChunk = !reachedEnd && indentOf(line) === base && !isCloser(line)

    // Blank runs between blocks are blocks of their own (never anchors), so
    // inserting code next to one never makes the block before it look edited.
    if (reachedEnd || startsChunk) {
      let blanks = 0
      while (blanks < run.length && isBlank(run[blanks]!)) blanks += 1
      if (blanks > 0) {
        chunks.push({ lines: run.slice(0, blanks), headCount: blanks, key: nextBlankKey() })
        run = run.slice(blanks)
      }
    }
    if (reachedEnd) {
      if (run.length > 0) chunks.push({ lines: run, headCount: run.length, key: '' })
      break
    }

    if (startsChunk) {
      const headerLines = headerLength(lines, j)
      const header = lines.slice(j, j + headerLines)
      current = {
        lines: [...run, ...header],
        headCount: run.length + headerLines,
        key: chunkKey(line),
      }
      chunks.push(current)
      i = j + headerLines
    } else if (current) {
      current.lines.push(...run, line)
      i = j + 1
    } else {
      current = { lines: [...run, line], headCount: run.length + 1, key: chunkKey(line) }
      chunks.push(current)
      i = j + 1
    }
  }
  return chunks
}

function sameLines(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((line, idx) => line === b[idx])
}

/**
 * Longest common subsequence of two arrays as index pairs, via Myers' O(ND)
 * algorithm. Returns no pairs when the edit distance exceeds MAX_EDITS.
 */
function lcsPairs<T>(a: T[], b: T[]): [number, number][] {
  const n = a.length
  const m = b.length
  if (n === 0 || m === 0) return []
  const max = Math.min(n + m, MAX_EDITS)
  const offset = max + 1
  const v = new Int32Array(2 * max + 3)
  const trace: Int32Array[] = []

  let found = -1
  for (let d = 0; d <= max && found < 0; d++) {
    trace.push(v.slice())
    for (let k = -d; k <= d; k += 2) {
      let x: number
      if (k === -d || (k !== d && v[k - 1 + offset]! < v[k + 1 + offset]!)) {
        x = v[k + 1 + offset]!
      } else {
        x = v[k - 1 + offset]! + 1
      }
      let y = x - k
      while (x < n && y < m && a[x] === b[y]) {
        x += 1
        y += 1
      }
      v[k + offset] = x
      if (x >= n && y >= m) {
        found = d
        break
      }
    }
  }
  if (found < 0) return []

  const pairs: [number, number][] = []
  let x = n
  let y = m
  for (let d = found; d > 0; d--) {
    const prev = trace[d]!
    const k = x - y
    const prevK =
      k === -d || (k !== d && prev[k - 1 + offset]! < prev[k + 1 + offset]!) ? k + 1 : k - 1
    const prevX = prev[prevK + offset]!
    const prevY = prevX - prevK
    while (x > prevX && y > prevY) {
      x -= 1
      y -= 1
      pairs.push([x, y])
    }
    x = prevX
    y = prevY
  }
  while (x > 0 && y > 0) {
    x -= 1
    y -= 1
    pairs.push([x, y])
  }
  return pairs.reverse()
}

/** Plain line diff; deletions come before insertions inside each change run. */
function lineDiff(oldLines: string[], newLines: string[]): Op[] {
  let start = 0
  while (
    start < oldLines.length &&
    start < newLines.length &&
    oldLines[start] === newLines[start]
  ) {
    start += 1
  }
  let oldEnd = oldLines.length
  let newEnd = newLines.length
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd -= 1
    newEnd -= 1
  }

  const ops: Op[] = oldLines.slice(0, start).map((text) => ({ kind: 'equal', text }))
  const oldMid = oldLines.slice(start, oldEnd)
  const newMid = newLines.slice(start, newEnd)

  const pairs = lcsPairs(oldMid, newMid)
  let oi = 0
  let ni = 0
  const flushChange = (oldUntil: number, newUntil: number) => {
    for (; oi < oldUntil; oi++) ops.push({ kind: 'delete', text: oldMid[oi]! })
    for (; ni < newUntil; ni++) ops.push({ kind: 'insert', text: newMid[ni]! })
  }
  for (const [pi, pj] of pairs) {
    flushChange(pi, pj)
    ops.push({ kind: 'equal', text: oldMid[pi]! })
    oi = pi + 1
    ni = pj + 1
  }
  flushChange(oldMid.length, newMid.length)

  for (const text of oldLines.slice(oldEnd)) ops.push({ kind: 'equal', text })
  return ops
}

function diffBlocks(oldLines: string[], newLines: string[], depth: number): Op[] {
  if (sameLines(oldLines, newLines)) {
    return oldLines.map((text) => ({ kind: 'equal', text }))
  }
  if (depth >= MAX_DEPTH || oldLines.length === 0 || newLines.length === 0) {
    return lineDiff(oldLines, newLines)
  }

  const oldChunks = splitChunks(oldLines)
  const newChunks = splitChunks(newLines)
  const anchors = lcsPairs(
    oldChunks.map((chunk) => chunk.key),
    newChunks.map((chunk) => chunk.key),
  )
  if (anchors.length === 0) return lineDiff(oldLines, newLines)

  const ops: Op[] = []
  let oi = 0
  let ni = 0
  const flushUnmatched = (oldUntil: number, newUntil: number) => {
    const oldRun = oldChunks.slice(oi, oldUntil).flatMap((chunk) => chunk.lines)
    const newRun = newChunks.slice(ni, newUntil).flatMap((chunk) => chunk.lines)
    ops.push(...lineDiff(oldRun, newRun))
  }

  for (const [pi, pj] of anchors) {
    flushUnmatched(pi, pj)
    ops.push(...diffMatchedChunks(oldChunks[pi]!, newChunks[pj]!, depth))
    oi = pi + 1
    ni = pj + 1
  }
  flushUnmatched(oldChunks.length, newChunks.length)
  return ops
}

/** Diffs two chunks with the same key: header lines first, then nested blocks. */
function diffMatchedChunks(oldChunk: Chunk, newChunk: Chunk, depth: number): Op[] {
  if (sameLines(oldChunk.lines, newChunk.lines)) {
    return oldChunk.lines.map((text) => ({ kind: 'equal', text }))
  }
  const oldHead = oldChunk.headCount
  const newHead = newChunk.headCount
  return [
    ...lineDiff(oldChunk.lines.slice(0, oldHead), newChunk.lines.slice(0, newHead)),
    ...diffBlocks(oldChunk.lines.slice(oldHead), newChunk.lines.slice(newHead), depth + 1),
  ]
}

function splitText(text: string): string[] {
  const lines = text.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  return lines
}

/** Unified-diff lines (with `@@` meta rows and 3 lines of context) for old vs new text. */
export function structuralDiffLines(oldText: string, newText: string): StructuralDiffLine[] {
  const ops = diffBlocks(splitText(oldText), splitText(newText), 0)

  const numbered: { op: Op; oldLine: number | null; newLine: number | null }[] = []
  let oldNo = 1
  let newNo = 1
  for (const op of ops) {
    if (op.kind === 'equal') numbered.push({ op, oldLine: oldNo++, newLine: newNo++ })
    else if (op.kind === 'delete') numbered.push({ op, oldLine: oldNo++, newLine: null })
    else numbered.push({ op, oldLine: null, newLine: newNo++ })
  }

  const keep = new Array<boolean>(numbered.length).fill(false)
  numbered.forEach((row, idx) => {
    if (row.op.kind === 'equal') return
    const from = Math.max(0, idx - CONTEXT_LINES)
    const to = Math.min(numbered.length - 1, idx + CONTEXT_LINES)
    for (let k = from; k <= to; k++) keep[k] = true
  })

  const out: StructuralDiffLine[] = []
  let idx = 0
  while (idx < numbered.length) {
    if (!keep[idx]) {
      idx += 1
      continue
    }
    let end = idx
    while (end < numbered.length && keep[end]) end += 1
    const hunk = numbered.slice(idx, end)
    const oldCount = hunk.filter((row) => row.oldLine !== null).length
    const newCount = hunk.filter((row) => row.newLine !== null).length
    const oldStart = hunk.find((row) => row.oldLine !== null)?.oldLine ?? oldNo
    const newStart = hunk.find((row) => row.newLine !== null)?.newLine ?? newNo
    out.push({
      type: 'meta',
      content: `@@ -${oldStart},${oldCount} +${newStart},${newCount} @@`,
      oldLine: null,
      newLine: null,
    })
    for (const row of hunk) {
      out.push({
        type:
          row.op.kind === 'equal' ? 'unchanged' : row.op.kind === 'delete' ? 'removed' : 'added',
        content: row.op.text,
        oldLine: row.oldLine,
        newLine: row.newLine,
      })
    }
    idx = end
  }
  return out
}
