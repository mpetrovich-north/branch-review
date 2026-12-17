import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  commitShasWithUnreadReplies,
  countOpenCommentsBySha,
  countResolvedCommentsBySha,
  formatCommentHeaderContext,
  hasMessageEdit,
  hasUnreadAgentReply,
} from '../src/comments.js'
import type { Comment, FileComment, LineComment, MessageEdit } from '../src/types.js'

describe('formatCommentHeaderContext', () => {
  it('when comment is on a commit then returns Comment on commit', () => {
    const comment = buildCommitComment('sha1', 'c1')

    const label = formatCommentHeaderContext(comment)

    assert.equal(label, 'Comment on commit')
  })

  it('when comment is on a file then returns Comment on file', () => {
    const comment = buildFileComment('sha1', 'c2', 'src/App.tsx')

    const label = formatCommentHeaderContext(comment)

    assert.equal(label, 'Comment on file')
  })

  it('when comment is on a single line without startLine then returns Comment on line X', () => {
    const comment = buildLineComment('sha1', 'c3', 'src/App.tsx', 42)

    const label = formatCommentHeaderContext(comment)

    assert.equal(label, 'Comment on line 42')
  })

  it('when comment has startLine equal to line then returns Comment on line X', () => {
    const comment = buildLineComment('sha1', 'c4', 'src/App.tsx', 42, 42)

    const label = formatCommentHeaderContext(comment)

    assert.equal(label, 'Comment on line 42')
  })

  it('when comment spans a range of lines then returns Comment on lines X-Y', () => {
    const comment = buildLineComment('sha1', 'c5', 'src/App.tsx', 50, 42)

    const label = formatCommentHeaderContext(comment)

    assert.equal(label, 'Comment on lines 42-50')
  })
})

describe('countOpenCommentsBySha', () => {
  it('when a commit has only a subject edit then counts it as one', () => {
    const messageEdits: Record<string, MessageEdit> = {
      sha1: { subject: 'feat: updated title' },
    }

    const counts = countOpenCommentsBySha([], messageEdits)

    assert.equal(counts.get('sha1'), 1)
  })

  it('when a commit has only a body edit then counts it as one', () => {
    const messageEdits: Record<string, MessageEdit> = {
      sha1: { body: 'Added more context.' },
    }

    const counts = countOpenCommentsBySha([], messageEdits)

    assert.equal(counts.get('sha1'), 1)
  })

  it('when a commit has open comments and a message edit then sums both', () => {
    const comments: Comment[] = [
      buildCommitComment('sha1', 'c1'),
      buildCommitComment('sha1', 'c2', true),
    ]
    const messageEdits: Record<string, MessageEdit> = {
      sha1: { subject: 'fix: clarify message', body: 'Details' },
    }

    const counts = countOpenCommentsBySha(comments, messageEdits)

    assert.equal(counts.get('sha1'), 2)
  })

  it('when a message edit has no subject or body then does not count it', () => {
    const messageEdits: Record<string, MessageEdit> = {
      sha1: {},
    }

    const counts = countOpenCommentsBySha([], messageEdits)

    assert.equal(counts.get('sha1'), undefined)
  })
})

describe('countResolvedCommentsBySha', () => {
  it('when a commit has open and resolved comments then counts only resolved comments', () => {
    const comments: Comment[] = [
      buildCommitComment('sha1', 'c1', false),
      buildCommitComment('sha1', 'c2', true),
      buildCommitComment('sha1', 'c3', true),
    ]

    const counts = countResolvedCommentsBySha(comments)

    assert.equal(counts.get('sha1'), 2)
  })

  it('when a commit has only open comments then omits it from the map', () => {
    const comments: Comment[] = [buildCommitComment('sha1', 'c1', false)]

    const counts = countResolvedCommentsBySha(comments)

    assert.equal(counts.get('sha1'), undefined)
  })

  it('when resolved comments span multiple commits then counts each commit separately', () => {
    const comments: Comment[] = [
      buildCommitComment('sha1', 'c1', true),
      buildCommitComment('sha2', 'c2', true),
      buildCommitComment('sha2', 'c3', true),
    ]

    const counts = countResolvedCommentsBySha(comments)

    assert.equal(counts.get('sha1'), 1)
    assert.equal(counts.get('sha2'), 2)
  })
})

describe('hasMessageEdit', () => {
  it('when edit is undefined then returns false', () => {
    const result = hasMessageEdit(undefined)

    assert.equal(result, false)
  })

  it('when edit has subject or body then returns true', () => {
    const subjectResult = hasMessageEdit({ subject: 'new title' })
    const bodyResult = hasMessageEdit({ body: 'new body' })

    assert.equal(subjectResult, true)
    assert.equal(bodyResult, true)
  })
})

describe('hasUnreadAgentReply', () => {
  it('when an open comment has an agent reply and no lastReadAt then returns true', () => {
    const comment: Comment = {
      ...buildCommitComment('sha1', 'c1'),
      replies: [
        {
          id: 'r1',
          role: 'agent',
          body: 'Because it caches values.',
          createdAt: '2026-01-01T00:05:00.000Z',
        },
      ],
    }

    const result = hasUnreadAgentReply(comment)

    assert.equal(result, true)
  })

  it('when an open comment has an agent reply newer than lastReadAt then returns true', () => {
    const comment: Comment = {
      ...buildCommitComment('sha1', 'c1'),
      lastReadAt: '2026-01-01T00:04:00.000Z',
      replies: [
        {
          id: 'r1',
          role: 'agent',
          body: 'Because it caches values.',
          createdAt: '2026-01-01T00:05:00.000Z',
        },
      ],
    }

    const result = hasUnreadAgentReply(comment)

    assert.equal(result, true)
  })

  it('when lastReadAt is at or after the latest agent reply then returns false', () => {
    const comment: Comment = {
      ...buildCommitComment('sha1', 'c1'),
      lastReadAt: '2026-01-01T00:05:00.000Z',
      replies: [
        {
          id: 'r1',
          role: 'agent',
          body: 'Because it caches values.',
          createdAt: '2026-01-01T00:05:00.000Z',
        },
      ],
    }

    const result = hasUnreadAgentReply(comment)

    assert.equal(result, false)
  })

  it('when the latest reply is from the reviewer then returns false', () => {
    const comment: Comment = {
      ...buildCommitComment('sha1', 'c1'),
      replies: [
        {
          id: 'r1',
          role: 'agent',
          body: 'First answer.',
          createdAt: '2026-01-01T00:05:00.000Z',
        },
        {
          id: 'r2',
          role: 'reviewer',
          body: 'Thanks, one more question.',
          createdAt: '2026-01-01T00:06:00.000Z',
        },
      ],
    }

    const result = hasUnreadAgentReply(comment)

    assert.equal(result, false)
  })

  it('when a comment with an agent reply is resolved then returns false', () => {
    const comment: Comment = {
      ...buildCommitComment('sha1', 'c1', true),
      replies: [
        {
          id: 'r1',
          role: 'agent',
          body: 'Done.',
          createdAt: '2026-01-01T00:05:00.000Z',
        },
      ],
    }

    const result = hasUnreadAgentReply(comment)

    assert.equal(result, false)
  })

  it('when an open comment has no replies then returns false', () => {
    const comment = buildCommitComment('sha1', 'c1')

    const result = hasUnreadAgentReply(comment)

    assert.equal(result, false)
  })
})

describe('commitShasWithUnreadReplies', () => {
  it('when comments span multiple commits then returns only commit shas with unread agent replies', () => {
    const comments: Comment[] = [
      {
        ...buildCommitComment('sha1', 'c1'),
        replies: [
          {
            id: 'r1',
            role: 'agent',
            body: 'Unread answer.',
            createdAt: '2026-01-01T00:05:00.000Z',
          },
        ],
      },
      {
        ...buildCommitComment('sha2', 'c2'),
        lastReadAt: '2026-01-01T00:06:00.000Z',
        replies: [
          {
            id: 'r2',
            role: 'agent',
            body: 'Read answer.',
            createdAt: '2026-01-01T00:05:00.000Z',
          },
        ],
      },
      {
        ...buildCommitComment('sha3', 'c3', true),
        replies: [
          {
            id: 'r3',
            role: 'agent',
            body: 'Resolved answer.',
            createdAt: '2026-01-01T00:05:00.000Z',
          },
        ],
      },
    ]

    const shas = commitShasWithUnreadReplies(comments)

    assert.deepEqual([...shas], ['sha1'])
  })
})

function buildCommitComment(commitSha: string, id: string, resolved = false): Comment {
  return {
    id,
    kind: 'commit',
    commitSha,
    body: 'Please clarify.',
    createdAt: '2026-01-01T00:00:00.000Z',
    resolved,
  }
}

function buildFileComment(commitSha: string, id: string, path: string): FileComment {
  return {
    id,
    kind: 'file',
    commitSha,
    path,
    body: 'Check this file.',
    createdAt: '2026-01-01T00:00:00.000Z',
  }
}

function buildLineComment(
  commitSha: string,
  id: string,
  path: string,
  line: number,
  startLine?: number,
): LineComment {
  return {
    id,
    kind: 'line',
    commitSha,
    path,
    line,
    startLine,
    lineType: 'added',
    body: 'Check this line.',
    createdAt: '2026-01-01T00:00:00.000Z',
  }
}
