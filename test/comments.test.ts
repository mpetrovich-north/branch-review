import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { countOpenCommentsBySha, hasMessageEdit } from '../src/comments.js'
import type { Comment, MessageEdit } from '../src/types.js'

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
