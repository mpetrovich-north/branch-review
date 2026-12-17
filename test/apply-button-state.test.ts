import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  APPLY_LOADING_PHRASES,
  buildApplyButtonState,
  countCommentsToApply,
  getApplyingLabel,
  hasApplyingComments,
} from '../src/applyButtonState.js'
import type { Comment } from '../src/types.js'

describe('buildApplyButtonState', () => {
  it('when auto apply is on then the button is disabled and says Auto Applying Comments', () => {
    const state = buildApplyButtonState({ autoApply: true, unresolvedCount: 3, applying: false })

    assert.deepEqual(state, { label: 'Auto Applying Comments', disabled: true, tone: 'idle' })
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

  it('when all comments were applied and none remain then the button is disabled and says All comments applied', () => {
    const state = buildApplyButtonState({
      autoApply: false,
      unresolvedCount: 0,
      applying: false,
      allApplied: true,
    })

    assert.deepEqual(state, { label: 'All comments applied', disabled: true, tone: 'done' })
  })

  it('when all comments were applied and auto apply is on then the button still says All comments applied', () => {
    const state = buildApplyButtonState({
      autoApply: true,
      unresolvedCount: 0,
      applying: false,
      allApplied: true,
    })

    assert.deepEqual(state, { label: 'All comments applied', disabled: true, tone: 'done' })
  })

  it('when allApplied is true but a new comment is open then the button returns to ready', () => {
    const state = buildApplyButtonState({
      autoApply: false,
      unresolvedCount: 1,
      applying: false,
      allApplied: true,
    })

    assert.deepEqual(state, { label: 'Apply 1 comment', disabled: false, tone: 'ready' })
  })
})

describe('getApplyingLabel', () => {
  it('when tick is zero then returns Applying…', () => {
    const label = getApplyingLabel(0)

    assert.equal(label, 'Applying…')
  })

  it('when tick is one then returns the first loading phrase', () => {
    const label = getApplyingLabel(1)

    assert.equal(label, APPLY_LOADING_PHRASES[0])
  })

  it('when tick exceeds the phrase count then wraps around to the first phrase', () => {
    const phrases = ['Reticulating splines…', 'Untangling diffs…']

    const label = getApplyingLabel(3, phrases)

    assert.equal(label, 'Reticulating splines…')
  })

  it('when phrases is empty then returns Applying…', () => {
    const label = getApplyingLabel(2, [])

    assert.equal(label, 'Applying…')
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

describe('hasApplyingComments', () => {
  it('when an unresolved comment has applyingAt then returns true', () => {
    const comments = [buildComment({ id: 'busy', applyingAt: '2026-01-01T00:00:05.000Z' })]

    const result = hasApplyingComments(comments)

    assert.equal(result, true)
  })

  it('when a resolved comment has applyingAt then returns false', () => {
    const comments = [
      buildComment({ id: 'done', resolved: true, applyingAt: '2026-01-01T00:00:05.000Z' }),
    ]

    const result = hasApplyingComments(comments)

    assert.equal(result, false)
  })

  it('when no comments have applyingAt then returns false', () => {
    const comments = [buildComment({ id: 'open' })]

    const result = hasApplyingComments(comments)

    assert.equal(result, false)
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
