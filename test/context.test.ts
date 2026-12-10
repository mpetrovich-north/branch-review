import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import { getCommitDiff } from '../server/git.js'
import {
  buildCommentContext,
  formatCommentContextText,
  sliceHunk,
} from '../mcp/context.js'
import { formatDiffLines } from '../mcp/format.js'
import type { Comment } from '../server/schema.js'
import { createFixtureRepo, type Fixture } from './helpers.js'

describe('comment context', () => {
  let fixture: Fixture

  before(async () => {
    fixture = await createFixtureRepo()
  })

  after(() => fixture.cleanup())

  function lineComment(overrides: Record<string, unknown> = {}): Comment {
    return {
      id: 'cmt_line',
      kind: 'line',
      commitSha: fixture.reviewSha,
      path: 'calc.js',
      line: 4,
      startLine: 3,
      lineType: 'added',
      body: 'Prefer reduce.',
      createdAt: new Date().toISOString(),
      ...overrides,
    } as Comment
  }

  test('slices the commented lines plus context', async () => {
    const files = await getCommitDiff(fixture.repoPath, fixture.reviewSha)
    const calc = files.find((f) => f.path === 'calc.js')
    assert.ok(calc)

    const hunk = sliceHunk(calc, lineComment() as Extract<Comment, { kind: 'line' }>, 2)
    assert.ok(hunk.length > 0)
    const covered = hunk.filter(
      (line) => line.newLine !== null && line.newLine >= 3 && line.newLine <= 4,
    )
    assert.equal(covered.length, 2)
  })

  test('contextLines=0 returns only the commented lines', async () => {
    const files = await getCommitDiff(fixture.repoPath, fixture.reviewSha)
    const calc = files.find((f) => f.path === 'calc.js')
    assert.ok(calc)

    const hunk = sliceHunk(calc, lineComment() as Extract<Comment, { kind: 'line' }>, 0)
    assert.equal(hunk.length, 2)
    assert.deepEqual(
      hunk.map((line) => line.newLine),
      [3, 4],
    )
  })

  test('builds context for a line comment', async () => {
    const comment = lineComment({ snippet: '    sum = sum + item.value' })
    const context = await buildCommentContext(fixture.repoPath, comment, 3)
    assert.equal(context.file?.path, 'calc.js')
    assert.ok(context.hunk.length >= 2)
    const rendered = formatDiffLines(context.hunk)
    assert.match(rendered, /sum = sum \+ item\.value/)
    const promptContext = formatCommentContextText(context)
    assert.match(promptContext, /Location: calc\.js:3-4 \(added\)/)
    assert.match(promptContext, /Commented line: sum = sum \+ item\.value/)
  })

  test('numbers each diff line with its marker and line number', async () => {
    const context = await buildCommentContext(fixture.repoPath, lineComment(), 12)
    const rendered = formatDiffLines(context.hunk)
    const lines = rendered.split('\n')

    const added = lines.find((line) => line.includes('sum = sum + item.value'))
    assert.ok(added)
    assert.match(added, /^\s+4 \+/)

    const removed = lines.find((line) => line.includes('return items.length'))
    assert.ok(removed)
    assert.match(removed, /^\s+2 -/)
  })

  test('file comments carry the whole file diff as the hunk', async () => {
    const context = await buildCommentContext(
      fixture.repoPath,
      lineComment({ kind: 'file', line: undefined, startLine: undefined, lineType: undefined }),
      3,
    )
    assert.equal(context.file?.path, 'calc.js')
    assert.ok(context.hunk.length > 0)
    assert.match(formatDiffLines(context.hunk), /sum = sum \+ item\.value/)
    assert.ok(context.commitSubject)
  })

  test('commit comments carry the full commit diff and subject', async () => {
    const context = await buildCommentContext(
      fixture.repoPath,
      {
        id: 'cmt_commit',
        kind: 'commit',
        commitSha: fixture.reviewSha,
        body: 'Subject should say why.',
        createdAt: new Date().toISOString(),
      },
      3,
    )
    assert.equal(context.file, null)
    assert.deepEqual(context.hunk, [])
    assert.ok(context.files.some((file) => file.path === 'calc.js'))
    assert.ok(context.commitSubject)
    const rendered = formatCommentContextText(context)
    assert.match(rendered, new RegExp(`Commit: ${fixture.reviewSha}`))
    assert.match(rendered, /Subject:/)
    assert.match(rendered, /sum = sum \+ item\.value/)
  })

  test('a commit that was rebased away reports itself, without throwing', async () => {
    const context = await buildCommentContext(
      fixture.repoPath,
      lineComment({ commitSha: '0'.repeat(40) }),
      3,
    )
    assert.equal(context.commitMissing, true)
    assert.equal(context.file, null)
    assert.deepEqual(context.hunk, [])
    assert.deepEqual(context.files, [])
  })

  test('slices and formats a cross-type line range spanning unchanged, removed, and added lines', async () => {
    const files = await getCommitDiff(fixture.repoPath, fixture.reviewSha)
    const calc = files.find((f) => f.path === 'calc.js')
    assert.ok(calc)

    const crossComment = lineComment({
      startLine: 1,
      startLineType: 'unchanged',
      line: 4,
      lineType: 'added',
    }) as Extract<Comment, { kind: 'line' }>
    const hunk = sliceHunk(calc, crossComment, 0)
    const types = new Set(hunk.map((line) => line.type))
    assert.equal(types.has('unchanged'), true)
    assert.equal(types.has('removed'), true)
    assert.equal(types.has('added'), true)

    const context = await buildCommentContext(fixture.repoPath, crossComment, 0)
    const promptContext = formatCommentContextText(context)
    assert.match(promptContext, /Location: calc\.js:1 \(unchanged\)-4 \(added\)/)
  })

  test('a stale path yields no file and no hunk', async () => {
    const context = await buildCommentContext(
      fixture.repoPath,
      lineComment({ path: 'deleted-since.js' }),
      3,
    )
    assert.equal(context.file, null)
    assert.deepEqual(context.hunk, [])
    assert.deepEqual(context.files, [])
    assert.equal(context.commitMissing, false, 'the commit exists; only the path is stale')
  })
})
