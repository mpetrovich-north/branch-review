import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  APPLY_LOADING_PHRASES,
  buildApplyButtonState,
  countCommentsToApply,
  getApplyingLabel,
  hasApplyingComments,
  hasPendingChangesToApply,
  isFixupCommit,
} from '../src/applyButtonState.js'
import type { Comment, CommitSummary, MessageEdit } from '../src/types.js'

describe('buildApplyButtonState', () => {
  it('when there are no changes to apply then the button is disabled and says No changes to apply', () => {
    const state = buildApplyButtonState({ hasChanges: false, applying: false })

    assert.deepEqual(state, { label: 'No changes to apply', disabled: true, tone: 'idle' })
  })

  it('when there are changes to apply then the button is enabled and says Apply changes and fixes', () => {
    const state = buildApplyButtonState({ hasChanges: true, applying: false })

    assert.deepEqual(state, { label: 'Apply changes and fixes', disabled: false, tone: 'ready' })
  })

  it('when an apply is running then the button is disabled and says Applying…', () => {
    const state = buildApplyButtonState({ hasChanges: true, applying: true })

    assert.deepEqual(state, { label: 'Applying…', disabled: true, tone: 'busy' })
  })

  it('when all changes were applied and none remain then the button is disabled and says All changes applied', () => {
    const state = buildApplyButtonState({
      hasChanges: false,
      applying: false,
      allApplied: true,
    })

    assert.deepEqual(state, { label: 'All changes applied', disabled: true, tone: 'done' })
  })

  it('when allApplied is true but a new change exists then the button returns to ready', () => {
    const state = buildApplyButtonState({
      hasChanges: true,
      applying: false,
      allApplied: true,
    })

    assert.deepEqual(state, { label: 'Apply changes and fixes', disabled: false, tone: 'ready' })
  })
})

describe('hasPendingChangesToApply', () => {
  it('when there are no open comments, fixup commits, or message edits then returns false', () => {
    const commits = [buildCommit({ sha: 'aaa', subject: 'feat: add widget' })]
    const comments = [buildComment({ id: 'done', resolved: true })]
    const messageEdits: Record<string, MessageEdit> = {}

    const result = hasPendingChangesToApply({ comments, commits, messageEdits })

    assert.equal(result, false)
  })

  it('when there is an open comment then returns true', () => {
    const commits = [buildCommit({ sha: 'aaa', subject: 'feat: add widget' })]
    const comments = [buildComment({ id: 'open' })]

    const result = hasPendingChangesToApply({ comments, commits, messageEdits: {} })

    assert.equal(result, true)
  })

  it('when there is a git fixup commit and no open comments then returns true', () => {
    const commits = [
      buildCommit({ sha: 'aaa', subject: 'feat: add widget' }),
      buildCommit({ sha: 'bbb', subject: 'fixup! feat: add widget' }),
    ]

    const result = hasPendingChangesToApply({ comments: [], commits, messageEdits: {} })

    assert.equal(result, true)
  })

  it('when there is a review fix commit and no open comments then returns true', () => {
    const commits = [
      buildCommit({ sha: 'aaa', subject: 'feat: add widget' }),
      buildCommit({ sha: 'bbb', subject: 'fix(review): tighten check' }),
    ]

    const result = hasPendingChangesToApply({ comments: [], commits, messageEdits: {} })

    assert.equal(result, true)
  })

  it('when there is a commit message edit on a branch commit then returns true', () => {
    const commits = [buildCommit({ sha: 'aaa', subject: 'feat: add widget' })]
    const messageEdits: Record<string, MessageEdit> = {
      aaa: { subject: 'feat: add widget v2' },
    }

    const result = hasPendingChangesToApply({ comments: [], commits, messageEdits })

    assert.equal(result, true)
  })
})

describe('isFixupCommit', () => {
  it('when subject starts with fixup! then returns true', () => {
    const commit = buildCommit({ subject: 'fixup! feat: add widget' })

    const result = isFixupCommit(commit)

    assert.equal(result, true)
  })

  it('when subject starts with fix(review): then returns true', () => {
    const commit = buildCommit({ subject: 'fix(review): rename variable' })

    const result = isFixupCommit(commit)

    assert.equal(result, true)
  })

  it('when body has the review comment trailer then returns true', () => {
    const commit = buildCommit({
      subject: 'tweak widget',
      body: 'Applies review comment 01JABC1234',
    })

    const result = isFixupCommit(commit)

    assert.equal(result, true)
  })

  it('when commit is a normal feature commit then returns false', () => {
    const commit = buildCommit({ subject: 'feat: add widget', body: '' })

    const result = isFixupCommit(commit)

    assert.equal(result, false)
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

function buildCommit(
  overrides: Partial<Pick<CommitSummary, 'sha' | 'subject' | 'body'>>,
): Pick<CommitSummary, 'sha' | 'subject' | 'body'> {
  const commit = {
    sha: 'abc1234',
    subject: 'feat: example',
    body: '',
    ...overrides,
  }
  return commit
}
