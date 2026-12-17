import { classifyFile } from '../src/fileTypes.js'
import type { DiffFile, DiffLine } from './git.js'

export type ResolvedDiffStrategy = 'structural' | 'lines'

export type DiffScoreMetrics = {
  visibleRows: number
  changeBlocks: number
  score: number
}

export type AutoDiffStrategyInput = {
  path: string
  status: DiffFile['status']
  linesDiff: DiffLine[]
  structuralDiff: DiffLine[]
  isBinary?: boolean
}

const CHANGE_BLOCK_WEIGHT = 5

/**
 * Picks `'structural'` or `'lines'` for a file under `'auto'` diff mode.
 *
 * Added, deleted, and binary files always use `'lines'`. Otherwise, compares
 * `score = visibleRows + changeBlocks * 5` (lower is better) and chooses the
 * lower-scoring strategy when it is more than 10% lower than the other. Ties
 * and scores within 10% prefer `'structural'` for `source` and `tests` files,
 * and `'lines'` for all other file types.
 */
export function chooseAutoDiffStrategy(input: AutoDiffStrategyInput): ResolvedDiffStrategy {
  if (input.status === 'added' || input.status === 'deleted' || input.isBinary) {
    return 'lines'
  }
  if (input.structuralDiff.length === 0) {
    return 'lines'
  }

  const linesMetrics = scoreDiffLines(input.linesDiff)
  const structuralMetrics = scoreDiffLines(input.structuralDiff)

  if (isMoreThanTenPercentLower(structuralMetrics.score, linesMetrics.score)) {
    return 'structural'
  }
  if (isMoreThanTenPercentLower(linesMetrics.score, structuralMetrics.score)) {
    return 'lines'
  }

  const preferred = prefersStructuralForPath(input.path) ? 'structural' : 'lines'
  return preferred
}

/** Computes `visibleRows`, `changeBlocks`, and `score = visibleRows + changeBlocks * 5`. */
export function scoreDiffLines(lines: DiffLine[]): DiffScoreMetrics {
  let visibleRows = 0
  let changeBlocks = 0
  let inChangeBlock = false

  for (const line of lines) {
    if (line.type === 'meta') {
      if (line.content.startsWith('@@') || line.kind === 'gap') {
        inChangeBlock = false
      }
      continue
    }

    visibleRows += 1
    const isChange = line.type === 'added' || line.type === 'removed'
    if (isChange) {
      if (!inChangeBlock) {
        changeBlocks += 1
        inChangeBlock = true
      }
    } else {
      inChangeBlock = false
    }
  }

  const score = visibleRows + changeBlocks * CHANGE_BLOCK_WEIGHT
  return { visibleRows, changeBlocks, score }
}

function isMoreThanTenPercentLower(candidate: number, baseline: number): boolean {
  const isLower = candidate * 10 < baseline * 9
  return isLower
}

function prefersStructuralForPath(filePath: string): boolean {
  const fileType = classifyFile(filePath)
  const prefersStructural = fileType === 'source' || fileType === 'tests'
  return prefersStructural
}
