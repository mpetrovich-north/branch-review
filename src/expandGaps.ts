/**
 * Turns the `gap` rows of a diff file into the rows that show: revealed
 * context lines, and `dots` rows that reveal more lines when clicked.
 *
 * A gap is the run of unchanged lines hidden between two hunks (or after the
 * last hunk). A click on a dots row reveals lines from the end of the gap that
 * is nearest the diff. A plain click reveals a small step. ⌥/⇧-click reveals
 * the rest of that hidden run. The reveal state is two counts per gap: lines
 * revealed from the top of the gap (just below the hunk above) and from the
 * bottom (just above the hunk below).
 *
 * A gap row may be followed by `scope` rows, the signature of the declaration
 * that encloses the hunk below. The signature sits between two dots rows, one
 * for the hidden lines above it and one for the hidden lines below it. When
 * shown lines touch the signature, it becomes a plain context row.
 */

import type { DiffExpand, DiffGap, DiffLine } from './types'

/** How many lines one click reveals. */
export const EXPAND_STEP = 10

/** Lines revealed so far at each end of one gap. */
export type GapExpansion = { top: number; bottom: number }

/** Reveal state for every gap in a file, keyed by `gap.from`. */
export type GapExpansions = Record<number, GapExpansion>

/** Splits file text into lines the same way the diff rows are split. */
export function sourceToLines(text: string): string[] {
  const lines = text.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
}

/**
 * Replaces each `gap` row (and the `scope` rows after it) with the rows that
 * show for the current reveal state. `sourceLines` is the new side of the file;
 * it is needed only once some lines are revealed.
 */
export function expandGaps(
  lines: DiffLine[],
  expansions: GapExpansions,
  sourceLines: string[] | null,
): DiffLine[] {
  const out: DiffLine[] = []
  let idx = 0
  while (idx < lines.length) {
    const line = lines[idx]!
    idx += 1
    if (line.kind !== 'gap' || !line.gap) {
      out.push(line)
      continue
    }
    const signature: DiffLine[] = []
    while (idx < lines.length && lines[idx]!.kind === 'scope') {
      signature.push(lines[idx]!)
      idx += 1
    }
    out.push(...gapRows(line.gap, signature, expansions[line.gap.from], sourceLines))
  }
  return out
}

function gapRows(
  gap: DiffGap,
  signature: DiffLine[],
  expansion: GapExpansion | undefined,
  sourceLines: string[] | null,
): DiffLine[] {
  const size = gap.to - gap.from + 1
  const canReveal = sourceLines !== null && sourceLines.length >= gap.to
  const top = canReveal ? Math.min(expansion?.top ?? 0, size) : 0
  const bottom = canReveal ? Math.min(expansion?.bottom ?? 0, size - top) : 0

  const topEnd = gap.from + top - 1
  const bottomStart = gap.to - bottom + 1
  const hiddenStart = topEnd + 1
  const hiddenEnd = bottomStart - 1

  const rows: DiffLine[] = []
  for (let n = gap.from; n <= topEnd; n++) rows.push(revealedRow(gap, n, sourceLines![n - 1]!))
  if (hiddenStart <= hiddenEnd) {
    rows.push(...hiddenRows(gap, signature, hiddenStart, hiddenEnd))
  }
  for (let n = bottomStart; n <= gap.to; n++) rows.push(revealedRow(gap, n, sourceLines![n - 1]!))
  return rows
}

function revealedRow(gap: DiffGap, newLine: number, content: string): DiffLine {
  return { type: 'unchanged', content, oldLine: newLine + gap.oldShift, newLine }
}

function dotsRow(gap: DiffGap, edge: DiffExpand['edge'], hidden: number): DiffLine {
  const expand: DiffExpand = {
    gapFrom: gap.from,
    edge,
    amount: Math.min(EXPAND_STEP, hidden),
    remaining: hidden,
  }
  return { type: 'meta', content: '', oldLine: null, newLine: null, kind: 'dots', expand }
}

/**
 * Rows for the part of a gap that is still hidden, `hiddenStart` to
 * `hiddenEnd` (new-file line numbers, inclusive).
 */
function hiddenRows(
  gap: DiffGap,
  signature: DiffLine[],
  hiddenStart: number,
  hiddenEnd: number,
): DiffLine[] {
  const hiddenCount = hiddenEnd - hiddenStart + 1
  // Without a signature, one dots row reveals from the end nearest the diff.
  const singleEdge = gap.trailing ? 'top' : 'bottom'
  if (signature.length === 0) return [dotsRow(gap, singleEdge, hiddenCount)]

  const firstLine = signature[0]!.newLine
  const lastLine = signature[signature.length - 1]!.newLine
  if (firstLine === null || lastLine === null) return [dotsRow(gap, singleEdge, hiddenCount)]

  const insideGap = firstLine >= gap.from && lastLine <= gap.to
  if (!insideGap) {
    // The signature is above the gap, so it labels the gap and does not sit in it.
    return [
      dotsRow(gap, 'top', hiddenCount),
      ...signature,
      dotsRow(gap, 'bottom', hiddenCount),
    ]
  }

  const insideHidden = firstLine >= hiddenStart && lastLine <= hiddenEnd
  if (!insideHidden) return [dotsRow(gap, singleEdge, hiddenCount)]

  // The signature is one of the hidden lines. The lines above and below it
  // are two separate runs, each revealed from the end nearest a hunk.
  const hiddenAbove = firstLine - hiddenStart
  const hiddenBelow = hiddenEnd - lastLine
  if (hiddenAbove === 0 || hiddenBelow === 0) {
    // Shown lines touch the signature, so it is a plain context line now. It
    // gets the same syntax colors as the lines around it.
    const context = signature.map((row) => revealedRow(gap, row.newLine!, row.content))
    return [
      ...(hiddenAbove > 0 ? [dotsRow(gap, 'top', hiddenAbove)] : []),
      ...context,
      ...(hiddenBelow > 0 ? [dotsRow(gap, 'bottom', hiddenBelow)] : []),
    ]
  }
  return [
    dotsRow(gap, 'top', hiddenAbove),
    ...signature,
    dotsRow(gap, 'bottom', hiddenBelow),
  ]
}
