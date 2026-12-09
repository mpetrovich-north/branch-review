import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { classifyCommentIntent, classifyCommentIntentForApply } from '../server/apply/classify.js'
import type { Comment, CommentReply } from '../server/schema.js'

describe('classifyCommentIntent', () => {
  it('when body is a bare question then returns question', () => {
    const intent = classifyCommentIntent('Why do we call this twice?')
    assert.equal(intent, 'question')
  })

  it('when body is a change request then returns fix', () => {
    const intent = classifyCommentIntent('Please rename this handler to saveView')
    assert.equal(intent, 'fix')
  })
})

describe('classifyCommentIntentForApply', () => {
  it('when a question thread gets a change request reply then returns fix', () => {
    const comment = buildLineComment('Why is this nullable?', [
      buildReply('r1', 'agent', 'Historical rows may lack the field.', '2026-01-01T00:00:01.000Z'),
      buildReply(
        'r2',
        'reviewer',
        'Please rename this handler to saveView',
        '2026-01-01T00:00:02.000Z',
      ),
    ])
    const intent = classifyCommentIntentForApply(comment)
    assert.equal(intent, 'fix')
  })

  it('when a question thread gets a clarifying follow-up without a question mark then stays question', () => {
    const comment = buildLineComment('What does this do?', [
      buildReply('r1', 'agent', 'This file defines built-in presets.', '2026-01-01T00:00:01.000Z'),
      buildReply(
        'r2',
        'reviewer',
        'I meant specifically the separators=(…) line',
        '2026-01-01T00:00:02.000Z',
      ),
    ])
    const intent = classifyCommentIntentForApply(comment)
    assert.equal(intent, 'question')
  })

  it('when a fix thread gets a follow-up without a question mark then stays fix', () => {
    const comment = buildLineComment('Rename sum to total', [
      buildReply('r1', 'reviewer', 'In calc.js too', '2026-01-01T00:00:01.000Z'),
    ])
    const intent = classifyCommentIntentForApply(comment)
    assert.equal(intent, 'fix')
  })

  it('when a fix thread gets a question follow-up then switches to question', () => {
    const comment = buildLineComment('Rename sum to total', [
      buildReply('r1', 'reviewer', 'Wait, why is it called sum?', '2026-01-01T00:00:01.000Z'),
    ])
    const intent = classifyCommentIntentForApply(comment)
    assert.equal(intent, 'question')
  })
})

function buildLineComment(body: string, replies: CommentReply[] = []): Comment {
  const comment: Comment = {
    id: 'c1',
    kind: 'line',
    commitSha: 'abc',
    path: 'f.ts',
    line: 1,
    lineType: 'added',
    body,
    createdAt: '2026-01-01T00:00:00.000Z',
    replies,
  }
  return comment
}

function buildReply(
  id: string,
  role: 'reviewer' | 'agent',
  body: string,
  createdAt: string,
): CommentReply {
  const reply: CommentReply = { id, role, body, createdAt }
  return reply
}