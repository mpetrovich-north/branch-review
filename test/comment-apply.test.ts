import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { Comment } from '../src/types.js'
import {
  applyingMessageReplyId,
  commentApplyUiState,
  commentWaitingForAgent,
} from '../src/commentApply.js'

type CommitComment = Extract<Comment, { kind: 'commit' }>

function baseComment(overrides: Partial<CommitComment> = {}): Comment {
  return {
    id: '01TEST',
    kind: 'commit',
    commitSha: 'abc123',
    body: 'Opening question?',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

describe('commentApplyUiState', () => {
  test('when dispatched without applyingAt then state is manual', () => {
    const state = commentApplyUiState(
      baseComment({ dispatched: true, dispatchedAt: '2026-01-01T00:00:00.000Z' }),
      false,
    )
    assert.equal(state, 'manual')
  })

  test('when auto apply is off and a countdown is stored then state is manual', () => {
    const state = commentApplyUiState(
      baseComment({ autoApplyDueAt: '2026-01-01T00:00:30.000Z' }),
      false,
    )
    assert.equal(state, 'manual')
  })

  test('when applyingAt then state is working', () => {
    const state = commentApplyUiState(
      baseComment({ dispatched: true, applyingAt: '2026-01-01T00:00:00.000Z' }),
      false,
    )
    assert.equal(state, 'working')
  })
})

describe('commentWaitingForAgent', () => {
  test('when dispatched and not applying then returns true', () => {
    const waiting = commentWaitingForAgent(
      baseComment({
        dispatched: true,
        dispatchedAt: '2026-01-01T00:00:00.000Z',
      }),
    )
    assert.equal(waiting, true)
  })

  test('when applyingAt is set then returns false', () => {
    const waiting = commentWaitingForAgent(
      baseComment({
        dispatched: true,
        applyingAt: '2026-01-01T00:00:00.000Z',
      }),
    )
    assert.equal(waiting, false)
  })
})

describe('applyingMessageReplyId', () => {
  test('when no reviewer replies then returns null', () => {
    assert.equal(applyingMessageReplyId(baseComment()), null)
  })

  test('when reviewer replies exist then returns the latest reviewer reply id', () => {
    const comment = baseComment({
      replies: [
        {
          id: 'r1',
          role: 'agent',
          body: 'Agent answer',
          createdAt: '2026-01-01T00:01:00.000Z',
        },
        {
          id: 'r2',
          role: 'reviewer',
          body: 'Follow-up',
          createdAt: '2026-01-01T00:02:00.000Z',
        },
      ],
    })
    assert.equal(applyingMessageReplyId(comment), 'r2')
  })
})