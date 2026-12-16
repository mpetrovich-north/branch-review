import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { findFirstOpenCommentId } from '../src/commentOrder.js'
import type { DiffFile, DiffLine, FileComment, LineComment } from '../src/types.js'

describe('findFirstOpenCommentId', () => {
  const file = buildFile('src/a.ts', [
    buildAddedLine(1),
    buildAddedLine(2),
    buildAddedLine(3),
    buildAddedLine(4),
    buildAddedLine(5),
  ])

  const cases: {
    title: string
    fileComments: FileComment[]
    lineComments: LineComment[]
    expected: string | undefined
  }[] = [
    {
      title: 'when the file has no comments then returns undefined',
      fileComments: [],
      lineComments: [],
      expected: undefined,
    },
    {
      title: 'when the file has a file comment and a line comment then the file comment is first',
      fileComments: [buildFileComment('file-1')],
      lineComments: [buildLineComment('line-1', 1)],
      expected: 'file-1',
    },
    {
      title: 'when the file has two file comments then the first listed file comment is first',
      fileComments: [buildFileComment('file-1'), buildFileComment('file-2')],
      lineComments: [],
      expected: 'file-1',
    },
    {
      title: 'when line comments are listed out of diff order then the one on the earliest diff line is first',
      fileComments: [],
      lineComments: [
        buildLineComment('line-5', 5),
        buildLineComment('line-3', 3),
        buildLineComment('line-4', 4),
      ],
      expected: 'line-3',
    },
    {
      title: 'when an earlier line comment was created later then diff position beats creation time',
      fileComments: [],
      lineComments: [
        buildLineComment('late-on-line-2', 2, { createdAt: '2026-02-01T00:00:00Z' }),
        buildLineComment('early-on-line-5', 5, { createdAt: '2026-01-01T00:00:00Z' }),
      ],
      expected: 'late-on-line-2',
    },
    {
      title: 'when the earliest file comment is resolved then the next open file comment is first',
      fileComments: [buildFileComment('file-1', { resolved: true }), buildFileComment('file-2')],
      lineComments: [buildLineComment('line-1', 1)],
      expected: 'file-2',
    },
    {
      title: 'when every file comment is resolved then the earliest open line comment is first',
      fileComments: [buildFileComment('file-1', { resolved: true })],
      lineComments: [buildLineComment('line-5', 5), buildLineComment('line-3', 3)],
      expected: 'line-3',
    },
    {
      title: 'when the earliest line comment is resolved then the next open line comment is first',
      fileComments: [],
      lineComments: [
        buildLineComment('line-2', 2, { resolved: true }),
        buildLineComment('line-5', 5),
      ],
      expected: 'line-5',
    },
    {
      title: 'when every comment is resolved then returns undefined',
      fileComments: [buildFileComment('file-1', { resolved: true })],
      lineComments: [buildLineComment('line-2', 2, { resolved: true })],
      expected: undefined,
    },
    {
      title: 'when a line comment anchors to a line missing from the diff then it sorts after anchored comments',
      fileComments: [],
      lineComments: [buildLineComment('missing', 99), buildLineComment('line-5', 5)],
      expected: 'line-5',
    },
  ]

  for (const testCase of cases) {
    it(testCase.title, () => {
      const result = findFirstOpenCommentId(
        file,
        testCase.fileComments,
        testCase.lineComments,
        true,
      )

      assert.equal(result, testCase.expected)
    })
  }
})

function buildFile(path: string, lines: DiffLine[]): DiffFile {
  const file = {
    path,
    status: 'modified',
    additions: 0,
    deletions: 0,
    lines,
  } as DiffFile
  return file
}

function buildAddedLine(lineNo: number): DiffLine {
  const line: DiffLine = {
    type: 'added',
    content: `line ${lineNo}`,
    oldLine: null,
    newLine: lineNo,
  }
  return line
}

function buildFileComment(id: string, overrides: Partial<FileComment> = {}): FileComment {
  const comment: FileComment = {
    id,
    kind: 'file',
    commitSha: 'sha1',
    path: 'src/a.ts',
    body: id,
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  }
  return comment
}

function buildLineComment(
  id: string,
  line: number,
  overrides: Partial<LineComment> = {},
): LineComment {
  const comment: LineComment = {
    id,
    kind: 'line',
    commitSha: 'sha1',
    path: 'src/a.ts',
    line,
    lineType: 'added',
    body: id,
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  }
  return comment
}
