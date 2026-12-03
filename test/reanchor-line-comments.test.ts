import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { anchorLineCommentInFile } from '../server/apply/reanchor-line-comments.js'
import type { DiffFile } from '../server/git.js'
import type { Comment } from '../server/schema.js'

type LineComment = Extract<Comment, { kind: 'line' }>

describe('reanchor line comments', () => {
  it('finds a new line number by stable identifier after content changes', () => {
    const file: DiffFile = {
      path: 'a.py',
      oldPath: null,
      status: 'modified',
      lines: [
        { type: 'meta', content: '@@', oldLine: null, newLine: null },
        {
          type: 'added',
          content: '    MAX_ALLOWED_SAVED_VIEWS_PER_OWNER: ClassVar[int] = 250',
          oldLine: null,
          newLine: 17,
        },
        {
          type: 'added',
          content: '    DEFAULT_RECENTLY_OPENED_WITHIN_DAYS: ClassVar[int] = 7',
          oldLine: null,
          newLine: 18,
        },
      ],
    }
    const comment: LineComment = {
      id: 'c1',
      kind: 'line',
      commitSha: 'abc',
      path: 'a.py',
      line: 14,
      startLine: 13,
      lineType: 'added',
      snippet: 'MAX_ALLOWED_SAVED_VIEWS_PER_OWNER = 250\nDEFAULT_RECENTLY_OPENED_WITHIN_DAYS = 7',
      body: 'move to class',
      createdAt: '2024-01-01T00:00:00Z',
    }
    const patch = anchorLineCommentInFile(file, comment)
    assert.equal(patch?.line, 18)
    assert.equal(patch?.startLine, 17)
    assert.match(patch?.snippet ?? '', /ClassVar/)
  })
})