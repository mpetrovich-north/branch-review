import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  APPLY_LOADING_PHRASES,
  buildApplyButtonState,
  countCommentsToApply,
  getApplyingLabel,
  hasApplyingComments,
  hasPendingChangesToApply,
  hasPendingCommitCleanups,
  isFixupCommit,
} from '../src/applyButtonState.js'
import type { Comment, CommitSummary, MessageEdit } from '../src/types.js'

describe('buildApplyButtonState', () => {
  it('when there are no comments or cleanup changes then the button is disabled and says No changes to apply', () => {
    const state = buildApplyButtonState({
      openCommentCount: 0,
      hasCleanupChanges: false,
      applying: false,
    })

    assert.deepEqual(state, {
      label: 'No changes to apply',
      disabled: true,
      tone: 'idle',
      action: null,
    })
  })

  it('when there is 1 open comment then the button says Apply 1 comment', () => {
    const state = buildApplyButtonState({
      openCommentCount: 1,
      hasCleanupChanges: false,
      applying: false,
    })

    assert.deepEqual(state, {
      label: 'Apply 1 comment',
      disabled: false,
      tone: 'ready',
      action: 'apply-comments',
    })
  })

  it('when there are multiple open comments and cleanup changes then the button prioritizes Apply n comments', () => {
    const state = buildApplyButtonState({
      openCommentCount: 3,
      hasCleanupChanges: true,
      applying: false,
    })

    assert.deepEqual(state, {
      label: 'Apply 3 comments',
      disabled: false,
      tone: 'ready',
      action: 'apply-comments',
    })
  })

  it('when there are 0 open comments and cleanup changes exist then the button says Clean up commits', () => {
    const state = buildApplyButtonState({
      openCommentCount: 0,
      hasCleanupChanges: true,
      applying: false,
    })

    assert.deepEqual(state, {
      label: 'Clean up commits',
      disabled: false,
      tone: 'ready',
      action: 'cleanup-commits',
    })
  })

  it('when applying comments is running then the button is disabled and says Applying…', () => {
    const state = buildApplyButtonState({
      openCommentCount: 2,
      hasCleanupChanges: false,
      applying: true,
      applyingAction: 'apply-comments',
    })

    assert.deepEqual(state, {
      label: 'Applying…',
      disabled: true,
      tone: 'busy',
      action: null,
    })
  })

  it('when cleaning up commits is running then the button is disabled and says Cleaning up…', () => {
    const state = buildApplyButtonState({
      openCommentCount: 0,
      hasCleanupChanges: true,
      applying: true,
      applyingAction: 'cleanup-commits',
    })

    assert.deepEqual(state, {
      label: 'Cleaning up…',
      disabled: true,
      tone: 'busy',
      action: null,
    })
  })

  it('when all changes were applied and none remain then the button is disabled and says All changes applied', () => {
    const state = buildApplyButtonState({
      openCommentCount: 0,
      hasCleanupChanges: false,
      applying: false,
      allApplied: true,
    })

    assert.deepEqual(state, {
      label: 'All changes applied',
      disabled: true,
      tone: 'done',
      action: null,
    })
  })

  it('when allApplied is true but cleanup changes exist then the button returns to Clean up commits', () => {
    const state = buildApplyButtonState({
      openCommentCount: 0,
      hasCleanupChanges: true,
      applying: false,
      allApplied: true,
    })

    assert.deepEqual(state, {
      label: 'Clean up commits',
      disabled: false,
      tone: 'ready',
      action: 'cleanup-commits',
    })
  })
})

describe('hasPendingCommitCleanups', () => {
  it('when there are only normal commits and no message edits then returns false', () => {
    const commits = [buildCommit({ sha: 'aaa', subject: 'feat: add widget' })]

    const result = hasPendingCommitCleanups({ commits, messageEdits: {} })

    assert.equal(result, false)
  })

  it('when there is a git fixup commit then returns true', () => {
    const commits = [
      buildCommit({ sha: 'aaa', subject: 'feat: add widget' }),
      buildCommit({ sha: 'bbb', subject: 'fixup! feat: add widget' }),
    ]

    const result = hasPendingCommitCleanups({ commits, messageEdits: {} })

    assert.equal(result, true)
  })

  it('when there is a commit message edit then returns true', () => {
    const commits = [buildCommit({ sha: 'aaa', subject: 'feat: add widget' })]
    const messageEdits: Record<string, MessageEdit> = {
      aaa: { subject: 'feat: add widget v2' },
    }

    const result = hasPendingCommitCleanups({ commits, messageEdits })

    assert.equal(result, true)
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

  it('when tick is zero with Cleaning up… initial label then returns Cleaning up…', () => {
    const label = getApplyingLabel(0, APPLY_LOADING_PHRASES, 'Cleaning up…')

    assert.equal(label, 'Cleaning up…')
  })

  it('when phrases is empty then returns Applying…', () => {
    const label = getApplyingLabel(2, [])

    assert.equal(label, 'Applying…')
  })
})

describe('countCommentsToApply', () => {
  it('when only commit guidance remains on a fixup then the next action is cleanup', () => {
    const commits = [buildCommit({ sha: 'abc', subject: 'fixup! Sum' })]
    const comments = [buildComment({ body: 'Split by owner' })]

    const openCommentCount = countCommentsToApply(comments, commits)
    const hasCleanupChanges = hasPendingCommitCleanups({ commits, messageEdits: {} })
    const state = buildApplyButtonState({ openCommentCount, hasCleanupChanges, applying: false })

    assert.equal(state.action, 'cleanup-commits')
  })

  it('when a fixup also has a file comment then the file comment still needs apply', () => {
    const commits = [buildCommit({ sha: 'abc', subject: 'fix(review): Sum' })]
    const comments = [buildComment({}), buildComment({ kind: 'file', path: 'calc.js' })]

    const count = countCommentsToApply(comments, commits)

    assert.equal(count, 1)
  })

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
