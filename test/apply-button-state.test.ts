import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { buildApplyButtonState, countCommentsToApply } from '../src/applyButtonState.js'
import type { Comment } from '../src/types.js'

describe('buildApplyButtonState', () => {
  it('when auto apply is on then the button is disabled and says Auto applying', () => {
    const state = buildApplyButtonState({ autoApply: true, unresolvedCount: 3, applying: false })

    assert.deepEqual(state, { label: 'Auto applying', disabled: true, tone: 'idle' })
  })

  it('when auto apply is off and no comments are unresolved then the button is disabled and says No comments to apply', () => {
    const state = buildApplyButtonState({ autoApply: false, unresolvedCount: 0, applying: false })

    assert.deepEqual(state, { label: 'No comments to apply', disabled: true, tone: 'idle' })
  })

  it('when auto apply is off and two comments are unresolved then the button is enabled and says Apply 2 comments', () => {
    const state = buildApplyButtonState({ autoApply: false, unresolvedCount: 2, applying: false })

    assert.deepEqual(state, { label: 'Apply 2 comments', disabled: false, tone: 'ready' })
  })

  it('when auto apply is off and one comment is unresolved then the label uses the singular', () => {
    const state = buildApplyButtonState({ autoApply: false, unresolvedCount: 1, applying: false })

    assert.equal(state.label, 'Apply 1 comment')
  })

  it('when an apply is running then the button is disabled and says Applying…', () => {
    const state = buildApplyButtonState({ autoApply: false, unresolvedCount: 2, applying: true })

    assert.deepEqual(state, { label: 'Applying…', disabled: true, tone: 'busy' })
  })

  it('when an apply is running and auto apply is on then the button still says Applying…', () => {
    const state = buildApplyButtonState({ autoApply: true, unresolvedCount: 0, applying: true })

    assert.equal(state.label, 'Applying…')
  })
})

describe('countCommentsToApply', () => {
  it('when comments are unresolved then counts them', () => {
    const comments = [buildComment({ id: 'a' }), buildComment({ id: 'b' })]

    const count = countCommentsToApply(comments)

    assert.equal(count, 2)
  })

  it('when a comment is resolved then it is not counted', () => {
    const comments = [buildComment({ id: 'open' }), buildComment({ id: 'done', resolved: true })]

    const count = countCommentsToApply(comments)

    assert.equal(count, 1)
  })

  it('when a comment is applying now then it is not counted', () => {
    const comments = [buildComment({ id: 'busy', applyingAt: '2026-01-01T00:00:05.000Z' })]

    const count = countCommentsToApply(comments)

    assert.equal(count, 0)
  })

  it('when a comment failed earlier with an apply error then it is counted', () => {
    const comments = [buildComment({ id: 'failed', applyError: 'not signed in' })]

    const count = countCommentsToApply(comments)

    assert.equal(count, 1)
  })
})

function buildComment(overrides: Partial<Comment>): Comment {
  const comment = {
    id: 'c1',
    kind: 'commit',
    body: 'Split this commit into two',
    commitSha: 'abc',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  } as Comment
  return comment
}
