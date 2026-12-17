import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { after, before, describe, test } from 'node:test'
import {
  addComment,
  addCommentReply,
  updateCommentReply,
  deleteCommentReply,
  readActiveReview,
  readLayersConfig,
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

  test('updateCommentReply changes the body and leaves the comment unsent when auto apply is off', async () => {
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
    assert.equal(updated?.dispatched, undefined)
    assert.equal(updated?.dispatchedAt, undefined)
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

  test('stores a cross-type line range even when startLine >= line across old and new sides', async () => {
    const file = await addComment(fixture.repoPath, 'feat/sum', 'main', {
      kind: 'line',
      commitSha: fixture.reviewSha,
      path: 'calc.js',
      startLine: 5,
      startLineType: 'removed',
      line: 3,
      lineType: 'added',
      body: 'This replacement drops the guard.',
    })
    const created = file.comments.at(-1)
    assert.ok(created && created.kind === 'line')
    assert.equal(created.startLine, 5)
    assert.equal(created.startLineType, 'removed')
    assert.equal(created.line, 3)
    assert.equal(created.lineType, 'added')
  })

  test('keeps startLine when startLine equals line across different line types', async () => {
    const file = await addComment(fixture.repoPath, 'feat/sum', 'main', {
      kind: 'line',
      commitSha: fixture.reviewSha,
      path: 'calc.js',
      startLine: 2,
      startLineType: 'removed',
      line: 2,
      lineType: 'added',
      body: 'Compare old and new line 2.',
    })
    const created = file.comments.at(-1)
    assert.ok(created && created.kind === 'line')
    assert.equal(created.startLine, 2)
    assert.equal(created.startLineType, 'removed')
    assert.equal(created.line, 2)
    assert.equal(created.lineType, 'added')
  })

  test('rejects startLine > line when both endpoints are on the same side', async () => {
    await assert.rejects(
      () =>
        addComment(fixture.repoPath, 'feat/sum', 'main', {
          kind: 'line',
          commitSha: fixture.reviewSha,
          path: 'calc.js',
          startLine: 5,
          startLineType: 'unchanged',
          line: 3,
          lineType: 'added',
          body: 'Inverted same-side range.',
        }),
      /startLine must be <= line/,
    )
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

describe('readLayersConfig', () => {
  let fixture: Fixture

  before(async () => {
    fixture = await createFixtureRepo()
  })

  after(() => fixture.cleanup())

  async function writeLayersFile(contents: string): Promise<void> {
    const dir = path.join(fixture.repoPath, '.branch-review')
    await mkdir(dir, { recursive: true })
    await writeFile(path.join(dir, 'layers.json'), contents, 'utf8')
  }

  test('when layers.json is missing then returns null', async () => {
    const layers = await readLayersConfig(fixture.repoPath)

    assert.equal(layers, null)
  })

  test('when layers.json is valid JSON then returns the parsed value', async () => {
    await writeLayersFile('{"layers":[{"name":"Web","match":["web/**"]}]}')

    const layers = await readLayersConfig(fixture.repoPath)

    assert.deepEqual(layers, { layers: [{ name: 'Web', match: ['web/**'] }] })
  })

  test('when layers.json is not valid JSON then returns null instead of throwing', async () => {
    await writeLayersFile('{ not json')

    const layers = await readLayersConfig(fixture.repoPath)

    assert.equal(layers, null)
  })
})

describe('updateComment body with auto apply', () => {
  test('when a comment body is edited with auto apply on and no delay then it reopens and dispatches again', async () => {
    const fixture = await createFixtureRepo()
    try {
      await writeConfig(fixture.repoPath, {
        baseBranch: 'main',
        reviewBranch: 'feat/sum',
        autoApply: true,
        autoApplyDelaySeconds: 0,
      })
      const createdFile = await addComment(fixture.repoPath, 'feat/sum', 'main', {
        kind: 'line',
        commitSha: fixture.reviewSha,
        path: 'calc.js',
        line: 4,
        lineType: 'added',
        body: 'Original body',
      })
      const commentId = createdFile.comments.at(-1)?.id
      assert.ok(commentId)
      await updateComment(fixture.repoPath, 'feat/sum', 'main', commentId, { resolved: true })

      const updatedFile = await updateComment(fixture.repoPath, 'feat/sum', 'main', commentId, {
        body: 'Edited body',
      })

      const updated = updatedFile.comments.find((c) => c.id === commentId)
      assert.equal(updated?.body, 'Edited body')
      assert.equal(updated?.resolved, undefined)
      assert.equal(updated?.dispatched, true)
      assert.ok(updated?.dispatchedAt)
    } finally {
      await fixture.cleanup()
    }
  })

  test('when a comment body is edited with auto apply on and a delay then it reopens and schedules auto apply', async () => {
    const fixture = await createFixtureRepo()
    try {
      await writeConfig(fixture.repoPath, {
        baseBranch: 'main',
        reviewBranch: 'feat/sum',
        autoApply: true,
        autoApplyDelaySeconds: 15,
      })
      const createdFile = await addComment(fixture.repoPath, 'feat/sum', 'main', {
        kind: 'line',
        commitSha: fixture.reviewSha,
        path: 'calc.js',
        line: 4,
        lineType: 'added',
        body: 'Original body',
      })
      const commentId = createdFile.comments.at(-1)?.id
      assert.ok(commentId)
      await updateComment(fixture.repoPath, 'feat/sum', 'main', commentId, {
        dispatched: true,
        resolved: true,
      })

      const updatedFile = await updateComment(fixture.repoPath, 'feat/sum', 'main', commentId, {
        body: 'Edited body',
      })

      const updated = updatedFile.comments.find((c) => c.id === commentId)
      assert.equal(updated?.body, 'Edited body')
      assert.equal(updated?.resolved, undefined)
      assert.equal(updated?.dispatched, undefined)
      assert.ok(updated?.autoApplyDueAt)
    } finally {
      await fixture.cleanup()
    }
  })

  test('when a comment body is edited with auto apply off then it does not dispatch the comment', async () => {
    const fixture = await createFixtureRepo()
    try {
      await writeConfig(fixture.repoPath, {
        baseBranch: 'main',
        reviewBranch: 'feat/sum',
        autoApply: false,
      })
      const createdFile = await addComment(fixture.repoPath, 'feat/sum', 'main', {
        kind: 'line',
        commitSha: fixture.reviewSha,
        path: 'calc.js',
        line: 4,
        lineType: 'added',
        body: 'Original body',
      })
      const commentId = createdFile.comments.at(-1)?.id
      assert.ok(commentId)

      const updatedFile = await updateComment(fixture.repoPath, 'feat/sum', 'main', commentId, {
        body: 'Edited body',
      })

      const updated = updatedFile.comments.find((c) => c.id === commentId)
      assert.equal(updated?.body, 'Edited body')
      assert.equal(updated?.dispatched, undefined)
      assert.equal(updated?.autoApplyDueAt, undefined)
    } finally {
      await fixture.cleanup()
    }
  })
})
