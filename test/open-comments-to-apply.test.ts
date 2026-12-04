import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { openCommentsToApply } from '../server/apply/planner.js'
import type { Comment } from '../server/schema.js'

type CommitComment = Extract<Comment, { kind: 'commit' }>

function commitComment(overrides: Partial<CommitComment>): Comment {
  return {
    id: 'c1',
    kind: 'commit',
    body: 'Split this commit into two',
    commitSha: 'abc',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('openCommentsToApply', () => {
  it('when a comment was never sent then it is included', () => {
    const comments = [commitComment({ id: 'unsent' })]
    const open = openCommentsToApply(comments)
    const ids = open.map((comment) => comment.id)
    assert.deepEqual(ids, ['unsent'])
  })

  it('when a comment failed earlier with an apply error then it is included', () => {
    const comments = [commitComment({ id: 'failed', applyError: 'not signed in' })]
    const open = openCommentsToApply(comments)
    const ids = open.map((comment) => comment.id)
    assert.deepEqual(ids, ['failed'])
  })

  it('when a comment is resolved then it is excluded', () => {
    const comments = [commitComment({ id: 'done', resolved: true })]
    const open = openCommentsToApply(comments)
    assert.deepEqual(open, [])
  })

  it('when a comment is applying now then it is excluded', () => {
    const comments = [commitComment({ id: 'busy', applyingAt: '2026-01-01T00:00:05.000Z' })]
    const open = openCommentsToApply(comments)
    assert.deepEqual(open, [])
  })

  it('when there are several open comments then they are ordered by creation time', () => {
    const comments = [
      commitComment({ id: 'later', createdAt: '2026-01-01T00:00:09.000Z' }),
      commitComment({ id: 'earlier', createdAt: '2026-01-01T00:00:01.000Z' }),
    ]
    const open = openCommentsToApply(comments)
    const ids = open.map((comment) => comment.id)
    assert.deepEqual(ids, ['earlier', 'later'])
  })
})
