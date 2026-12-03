import assert from 'node:assert/strict'
import { after, before, describe, test } from 'node:test'
import {
  addComment,
  addCommentReply,
  updateCommentReply,
  deleteCommentReply,
  readActiveReview,
  updateComment,
  writeConfig,
} from '../server/review-store.js'
import { createFixtureRepo, type Fixture } from './helpers.js'

describe('dispatch flag', () => {
  let fixture: Fixture

  before(async () => {
    fixture = await createFixtureRepo()
    await writeConfig(fixture.repoPath, { baseBranch: 'main', reviewBranch: 'feat/sum' })
  })

  after(() => fixture.cleanup())

  async function seedComment(body: string): Promise<string> {
    const file = await addComment(fixture.repoPath, 'feat/sum', 'main', {
      kind: 'line',
      commitSha: fixture.reviewSha,
      path: 'calc.js',
      line: 4,
      startLine: 3,
      lineType: 'added',
      body,
    })
    const created = file.comments.at(-1)
    assert.ok(created)
    return created.id
  }

  test('new comments are not dispatched', async () => {
    const id = await seedComment('Prefer reduce here.')
    const { file } = await readActiveReview(fixture.repoPath)
    const comment = file.comments.find((c) => c.id === id)
    assert.equal(comment?.dispatched, undefined)
    assert.equal(comment?.dispatchedAt, undefined)
  })

  test('dispatching stamps dispatchedAt', async () => {
    const id = await seedComment('Name this variable.')
    const file = await updateComment(fixture.repoPath, 'feat/sum', 'main', id, {
      dispatched: true,
    })
    const comment = file.comments.find((c) => c.id === id)
    assert.equal(comment?.dispatched, true)
    assert.ok(comment?.dispatchedAt)
    assert.doesNotThrow(() => new Date(comment.dispatchedAt as string).toISOString())
  })

  test('undispatching clears both fields', async () => {
    const id = await seedComment('Drop this branch.')
    await updateComment(fixture.repoPath, 'feat/sum', 'main', id, { dispatched: true })
    const file = await updateComment(fixture.repoPath, 'feat/sum', 'main', id, {
      dispatched: false,
    })
    const comment = file.comments.find((c) => c.id === id)
    assert.equal(comment?.dispatched, undefined)
    assert.equal(comment?.dispatchedAt, undefined)
  })

  test('resolving keeps the dispatch record', async () => {
    const id = await seedComment('Extract a helper.')
    await updateComment(fixture.repoPath, 'feat/sum', 'main', id, { dispatched: true })
    const file = await updateComment(fixture.repoPath, 'feat/sum', 'main', id, {
      resolved: true,
    })
    const comment = file.comments.find((c) => c.id === id)
    assert.equal(comment?.resolved, true)
    assert.equal(comment?.dispatched, true)
  })

  test('addCommentReply appends a reviewer message and reopens a resolved comment', async () => {
    const id = await seedComment('Why is this nullable?')
    await updateComment(fixture.repoPath, 'feat/sum', 'main', id, {
      resolved: true,
      dispatched: true,
    })
    const file = await addCommentReply(fixture.repoPath, 'feat/sum', 'main', id, {
      body: 'Can we narrow the type instead?',
    })
    const comment = file.comments.find((c) => c.id === id)
    assert.equal(comment?.resolved, undefined)
    assert.equal(comment?.replies?.length, 1)
    assert.equal(comment?.replies?.[0]?.role, 'reviewer')
    assert.equal(comment?.replies?.[0]?.body, 'Can we narrow the type instead?')
  })

  test('updateCommentReply changes body and dispatches for the agent', async () => {
    const id = await seedComment('Why is this nullable?')
    await addCommentReply(fixture.repoPath, 'feat/sum', 'main', id, {
      body: 'First follow-up',
    })
    const { file: before } = await readActiveReview(fixture.repoPath)
    const comment = before.comments.find((c) => c.id === id)
    const replyId = comment?.replies?.[0]?.id
    assert.ok(replyId)

    const file = await updateCommentReply(fixture.repoPath, 'feat/sum', 'main', id, replyId!, {
      body: 'Revised follow-up',
    })
    const updated = file.comments.find((c) => c.id === id)
    assert.equal(updated?.replies?.[0]?.body, 'Revised follow-up')
    assert.equal(updated?.dispatched, true)
    assert.ok(updated?.dispatchedAt)
  })

  test('deleteCommentReply removes a stored reply', async () => {
    const id = await seedComment('Why is this nullable?')
    await addCommentReply(fixture.repoPath, 'feat/sum', 'main', id, {
      body: 'Follow-up question',
    })
    const { file: before } = await readActiveReview(fixture.repoPath)
    const comment = before.comments.find((c) => c.id === id)
    const replyId = comment?.replies?.[0]?.id
    assert.ok(replyId)

    const file = await deleteCommentReply(fixture.repoPath, 'feat/sum', 'main', id, replyId!)
    const updated = file.comments.find((c) => c.id === id)
    assert.equal(updated?.replies?.length ?? 0, 0)
  })

  test('readActiveReview rejects a repo with no config', async () => {
    const bare = await createFixtureRepo()
    try {
      await assert.rejects(() => readActiveReview(bare.repoPath), /No review configured/)
    } finally {
      await bare.cleanup()
    }
  })
})
