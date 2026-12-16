import assert from 'node:assert/strict'
import { access } from 'node:fs/promises'
import path from 'node:path'
import { describe, test } from 'node:test'
import { firstReadyComment, tickRepo } from '../server/apply/orchestrator.js'
import {
  addComment,
  addCommentReply,
  mutateComments,
  readComments,
  updateComment,
  updateCommentReply,
  writeConfig,
} from '../server/review-store.js'
import type { Comment, ReviewConfig } from '../server/schema.js'
import { createFakeBin, createFixtureRepo, type Fixture } from './helpers.js'

describe('comments with auto apply off', () => {
  test('when a reply is added to a comment that was sent and resolved then the agent never runs', async () => {
    const fixture = await createFixtureRepo()
    const bin = await createFakeBin({ 'cursor-agent': 'touch "$MARKER"\necho answer' })
    const marker = path.join(bin.dir, 'agent-ran')
    const previous = { PATH: process.env.PATH, MARKER: process.env.MARKER }
    try {
      const id = await seedComment(fixture, { autoApplyDriver: 'cursor' })
      await updateComment(fixture.repoPath, 'feat/sum', 'main', id, { dispatched: true })
      await updateComment(fixture.repoPath, 'feat/sum', 'main', id, { resolved: true })

      await addCommentReply(fixture.repoPath, 'feat/sum', 'main', id, { body: 'And this line?' })
      process.env.PATH = `${bin.dir}:${previous.PATH}`
      process.env.MARKER = marker
      await tickRepo(fixture.repoPath)

      const comment = await readOne(fixture, id)
      assert.equal(comment.dispatched, undefined)
      assert.equal(comment.resolved, undefined)
      assert.equal(await fileExists(marker), false)
    } finally {
      restoreEnv(previous)
      await bin.cleanup()
      await fixture.cleanup()
    }
  })

  test('when a reply is added to a comment that was sent and resolved then it waits for the reviewer to send it again', async () => {
    const fixture = await createFixtureRepo()
    try {
      const id = await seedComment(fixture, {})
      await updateComment(fixture.repoPath, 'feat/sum', 'main', id, { dispatched: true })
      await updateComment(fixture.repoPath, 'feat/sum', 'main', id, { resolved: true })

      await addCommentReply(fixture.repoPath, 'feat/sum', 'main', id, { body: 'And this line?' })

      const afterReply = await readComments(fixture.repoPath, 'feat/sum', 'main')
      assert.equal(firstReadyComment(afterReply.comments), null)

      await updateComment(fixture.repoPath, 'feat/sum', 'main', id, { dispatched: true })

      const afterSend = await readComments(fixture.repoPath, 'feat/sum', 'main')
      assert.equal(firstReadyComment(afterSend.comments)?.id, id)
    } finally {
      await fixture.cleanup()
    }
  })

  test('when a sent and resolved comment is reopened then it is not sent again', async () => {
    const fixture = await createFixtureRepo()
    try {
      const id = await seedComment(fixture, {})
      await updateComment(fixture.repoPath, 'feat/sum', 'main', id, { dispatched: true })
      await updateComment(fixture.repoPath, 'feat/sum', 'main', id, { resolved: true })

      const file = await updateComment(fixture.repoPath, 'feat/sum', 'main', id, {
        resolved: false,
      })

      const comment = file.comments.find((entry) => entry.id === id)
      assert.equal(comment?.dispatched, undefined)
      assert.equal(firstReadyComment(file.comments), null)
    } finally {
      await fixture.cleanup()
    }
  })

  test('when a reviewer reply is edited then the comment is not sent to the agent', async () => {
    const fixture = await createFixtureRepo()
    try {
      const id = await seedComment(fixture, {})
      const withReply = await addCommentReply(fixture.repoPath, 'feat/sum', 'main', id, {
        body: 'First follow-up',
      })
      const replyId = withReply.comments.find((entry) => entry.id === id)?.replies?.[0]?.id
      assert.ok(replyId)

      const file = await updateCommentReply(fixture.repoPath, 'feat/sum', 'main', id, replyId, {
        body: 'Revised follow-up',
      })

      const comment = file.comments.find((entry) => entry.id === id)
      assert.equal(comment?.dispatched, undefined)
      assert.equal(firstReadyComment(file.comments), null)
    } finally {
      await fixture.cleanup()
    }
  })

  test('when auto apply is switched off after the countdown sent the comment but before the agent started then the agent never runs', async () => {
    const fixture = await createFixtureRepo()
    const bin = await createFakeBin({ 'cursor-agent': 'touch "$MARKER"\necho answer' })
    const marker = path.join(bin.dir, 'agent-ran')
    const previous = { PATH: process.env.PATH, MARKER: process.env.MARKER }
    try {
      const id = await seedComment(fixture, { autoApply: true, autoApplyDelaySeconds: 0 })
      const queued = await readOne(fixture, id)
      assert.equal(queued.dispatched, true)

      await writeConfig(fixture.repoPath, {
        baseBranch: 'main',
        reviewBranch: 'feat/sum',
        autoApply: false,
        autoApplyDriver: 'cursor',
      })
      process.env.PATH = `${bin.dir}:${previous.PATH}`
      process.env.MARKER = marker
      await tickRepo(fixture.repoPath)

      const comment = await readOne(fixture, id)
      assert.equal(comment.dispatched, undefined)
      assert.equal(comment.dispatchedAt, undefined)
      assert.equal(await fileExists(marker), false)
    } finally {
      restoreEnv(previous)
      await bin.cleanup()
      await fixture.cleanup()
    }
  })

  test('when auto apply is switched off while the agent already works on a comment then that run is left alone', async () => {
    const fixture = await createFixtureRepo()
    try {
      const id = await seedComment(fixture, { autoApply: true, autoApplyDelaySeconds: 0 })
      await markApplying(fixture, id)

      await writeConfig(fixture.repoPath, {
        baseBranch: 'main',
        reviewBranch: 'feat/sum',
        autoApply: false,
      })

      const comment = await readOne(fixture, id)
      assert.equal(comment.dispatched, true)
      assert.ok(comment.applyingAt)
    } finally {
      await fixture.cleanup()
    }
  })

  test('when auto apply is switched off during a countdown then the comment is not sent later', async () => {
    const fixture = await createFixtureRepo()
    try {
      const id = await seedComment(fixture, { autoApply: true, autoApplyDelaySeconds: 60 })
      const counting = await readOne(fixture, id)
      assert.ok(counting.autoApplyDueAt)

      await writeConfig(fixture.repoPath, {
        baseBranch: 'main',
        reviewBranch: 'feat/sum',
        autoApply: false,
        autoApplyDelaySeconds: 60,
      })

      const comment = await readOne(fixture, id)
      assert.equal(comment.autoApplyDueAt, undefined)
      assert.equal(comment.autoApplyPaused, undefined)
      assert.equal(comment.dispatched, undefined)
    } finally {
      await fixture.cleanup()
    }
  })
})

describe('comments with auto apply on', () => {
  test('when a reply is added with no delay then the comment is sent at once', async () => {
    const fixture = await createFixtureRepo()
    try {
      const id = await seedComment(fixture, { autoApply: true, autoApplyDelaySeconds: 0 })

      const file = await addCommentReply(fixture.repoPath, 'feat/sum', 'main', id, {
        body: 'And this line?',
      })

      const comment = file.comments.find((entry) => entry.id === id)
      assert.equal(comment?.dispatched, true)
    } finally {
      await fixture.cleanup()
    }
  })

  test('when a reply is added with a delay then the comment counts down and is not sent yet', async () => {
    const fixture = await createFixtureRepo()
    try {
      const id = await seedComment(fixture, { autoApply: true, autoApplyDelaySeconds: 60 })

      const file = await addCommentReply(fixture.repoPath, 'feat/sum', 'main', id, {
        body: 'And this line?',
      })

      const comment = file.comments.find((entry) => entry.id === id)
      assert.equal(comment?.dispatched, undefined)
      assert.ok(comment?.autoApplyDueAt)
    } finally {
      await fixture.cleanup()
    }
  })
})

async function seedComment(
  fixture: Fixture,
  config: Partial<ReviewConfig>,
): Promise<string> {
  await writeConfig(fixture.repoPath, {
    baseBranch: 'main',
    reviewBranch: 'feat/sum',
    ...config,
  })
  const file = await addComment(fixture.repoPath, 'feat/sum', 'main', {
    kind: 'line',
    commitSha: fixture.reviewSha,
    path: 'calc.js',
    line: 4,
    lineType: 'added',
    body: 'What does this do?',
  })
  const created = file.comments.at(-1)
  assert.ok(created)
  return created.id
}

async function readOne(fixture: Fixture, id: string): Promise<Comment> {
  const file = await readComments(fixture.repoPath, 'feat/sum', 'main')
  const comment = file.comments.find((entry) => entry.id === id)
  assert.ok(comment)
  return comment
}

async function markApplying(fixture: Fixture, id: string): Promise<void> {
  await mutateComments(fixture.repoPath, 'feat/sum', 'main', (file) => {
    const comment = file.comments.find((entry) => entry.id === id)
    assert.ok(comment)
    comment.applyingAt = new Date().toISOString()
  })
}

async function fileExists(file: string): Promise<boolean> {
  try {
    await access(file)
    return true
  } catch {
    return false
  }
}

function restoreEnv(previous: Record<string, string | undefined>): void {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
}
