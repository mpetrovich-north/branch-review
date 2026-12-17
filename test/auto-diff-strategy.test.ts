import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { chooseAutoDiffStrategy, scoreDiffLines } from '../server/auto-diff-strategy.js'
import { isDiffStrategy, type DiffLine } from '../server/git.js'

describe('scoreDiffLines', () => {
  it('when diff has meta rows and separate change blocks then scores visibleRows plus five per block', () => {
    const lines: DiffLine[] = [
      buildMetaLine('@@ -1,6 +1,6 @@'),
      buildLine('unchanged', 'const a = 1', 1, 1),
      buildLine('removed', 'const b = 2', 2, null),
      buildLine('added', 'const b = 3', null, 2),
      buildLine('unchanged', 'const c = 4', 3, 3),
      buildLine('added', 'const d = 5', null, 4),
      buildLine('unchanged', 'const e = 6', 4, 5),
    ]

    const metrics = scoreDiffLines(lines)

    assert.equal(metrics.visibleRows, 6)
    assert.equal(metrics.changeBlocks, 2)
    assert.equal(metrics.score, 16)
  })

  it('when two change runs are separated only by a hunk header then counts two change blocks', () => {
    const lines: DiffLine[] = [
      buildMetaLine('@@ -1,1 +1,1 @@'),
      buildLine('added', 'first', null, 1),
      buildMetaLine('@@ -10,1 +10,1 @@'),
      buildLine('added', 'second', null, 10),
    ]

    const metrics = scoreDiffLines(lines)

    assert.equal(metrics.visibleRows, 2)
    assert.equal(metrics.changeBlocks, 2)
    assert.equal(metrics.score, 12)
  })

  it('when no-newline meta row sits between removed and added lines then keeps one change block', () => {
    const lines: DiffLine[] = [
      buildMetaLine('@@ -1,1 +1,1 @@'),
      buildLine('removed', 'old end', 1, null),
      buildMetaLine('\\ No newline at end of file'),
      buildLine('added', 'new end', null, 1),
    ]

    const metrics = scoreDiffLines(lines)

    assert.equal(metrics.visibleRows, 2)
    assert.equal(metrics.changeBlocks, 1)
    assert.equal(metrics.score, 7)
  })
})

describe('chooseAutoDiffStrategy', () => {
  it('when file status is added then chooses lines', () => {
    const linesDiff = buildDiffWithScore(50)
    const structuralDiff = buildDiffWithScore(10)

    const strategy = chooseAutoDiffStrategy({
      path: 'src/newFile.ts',
      status: 'added',
      linesDiff,
      structuralDiff,
    })

    assert.equal(strategy, 'lines')
  })

  it('when file status is deleted then chooses lines', () => {
    const linesDiff = buildDiffWithScore(50)
    const structuralDiff = buildDiffWithScore(10)

    const strategy = chooseAutoDiffStrategy({
      path: 'src/oldFile.ts',
      status: 'deleted',
      linesDiff,
      structuralDiff,
    })

    assert.equal(strategy, 'lines')
  })

  it('when file is binary then chooses lines', () => {
    const linesDiff = buildDiffWithScore(50)
    const structuralDiff = buildDiffWithScore(10)

    const strategy = chooseAutoDiffStrategy({
      path: 'src/blob.ts',
      status: 'modified',
      linesDiff,
      structuralDiff,
      isBinary: true,
    })

    assert.equal(strategy, 'lines')
  })

  it('when structural score is more than ten percent lower than lines score then chooses structural even for docs', () => {
    const linesDiff = buildDiffWithScore(100)
    const structuralDiff = buildDiffWithScore(89)

    const strategy = chooseAutoDiffStrategy({
      path: 'docs/guide.md',
      status: 'modified',
      linesDiff,
      structuralDiff,
    })

    assert.equal(strategy, 'structural')
  })

  it('when lines score is more than ten percent lower than structural score then chooses lines even for source', () => {
    const linesDiff = buildDiffWithScore(89)
    const structuralDiff = buildDiffWithScore(100)

    const strategy = chooseAutoDiffStrategy({
      path: 'src/service.ts',
      status: 'modified',
      linesDiff,
      structuralDiff,
    })

    assert.equal(strategy, 'lines')
  })

  it('when scores are within ten percent for a source file then chooses structural', () => {
    const linesDiff = buildDiffWithScore(90)
    const structuralDiff = buildDiffWithScore(100)

    const strategy = chooseAutoDiffStrategy({
      path: 'src/service.ts',
      status: 'modified',
      linesDiff,
      structuralDiff,
    })

    assert.equal(strategy, 'structural')
  })

  it('when scores are within ten percent for a test file then chooses structural', () => {
    const linesDiff = buildDiffWithScore(90)
    const structuralDiff = buildDiffWithScore(100)

    const strategy = chooseAutoDiffStrategy({
      path: 'test/service.test.ts',
      status: 'renamed',
      linesDiff,
      structuralDiff,
    })

    assert.equal(strategy, 'structural')
  })

  it('when scores are within ten percent for a configuration file then chooses lines', () => {
    const linesDiff = buildDiffWithScore(100)
    const structuralDiff = buildDiffWithScore(90)

    const strategy = chooseAutoDiffStrategy({
      path: 'config/settings.yaml',
      status: 'modified',
      linesDiff,
      structuralDiff,
    })

    assert.equal(strategy, 'lines')
  })

  it('when scores are tied for a docs file then chooses lines', () => {
    const linesDiff = buildDiffWithScore(20)
    const structuralDiff = buildDiffWithScore(20)

    const strategy = chooseAutoDiffStrategy({
      path: 'README.md',
      status: 'modified',
      linesDiff,
      structuralDiff,
    })

    assert.equal(strategy, 'lines')
  })

  it('when scores are tied for styles or migrations then chooses lines', () => {
    const linesDiff = buildDiffWithScore(20)
    const structuralDiff = buildDiffWithScore(20)

    const stylesStrategy = chooseAutoDiffStrategy({
      path: 'src/App.css',
      status: 'modified',
      linesDiff,
      structuralDiff,
    })
    const migrationStrategy = chooseAutoDiffStrategy({
      path: 'migrations/001_init.sql',
      status: 'modified',
      linesDiff,
      structuralDiff,
    })

    assert.equal(stylesStrategy, 'lines')
    assert.equal(migrationStrategy, 'lines')
  })
})

describe('isDiffStrategy', () => {
  it('when strategy is auto, structural, or lines then returns true', () => {
    assert.equal(isDiffStrategy('auto'), true)
    assert.equal(isDiffStrategy('structural'), true)
    assert.equal(isDiffStrategy('lines'), true)
    assert.equal(isDiffStrategy('other'), false)
  })
})

function buildMetaLine(content: string): DiffLine {
  const line: DiffLine = { type: 'meta', content, oldLine: null, newLine: null }
  return line
}

function buildLine(
  type: 'added' | 'removed' | 'unchanged',
  content: string,
  oldLine: number | null,
  newLine: number | null,
): DiffLine {
  const line: DiffLine = { type, content, oldLine, newLine }
  return line
}

/** Builds a single-block diff (`changeBlocks = 1`) whose score equals `targetScore` (>= 6). */
function buildDiffWithScore(targetScore: number): DiffLine[] {
  const visibleRows = targetScore - 5
  const lines: DiffLine[] = [buildMetaLine('@@ -1,1 +1,1 @@')]
  for (let i = 1; i <= visibleRows; i += 1) {
    lines.push(buildLine('added', `line ${i}`, null, i))
  }
  return lines
}
