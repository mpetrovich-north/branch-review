import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { classifyCommentIntent, classifyCommentIntentForApply } from '../server/apply/classify.js'

describe('classifyCommentIntent', () => {
  it('treats bare questions as questions', () => {
    assert.equal(classifyCommentIntent('Why do we call this twice?'), 'question')
  })

  it('treats change requests as fixes', () => {
    assert.equal(classifyCommentIntent('Please rename this handler to saveView'), 'fix')
  })
})

describe('classifyCommentIntentForApply', () => {
  it('uses the latest reviewer reply when the thread has follow-ups', () => {
    const intent = classifyCommentIntentForApply({
      id: 'c1',
      kind: 'line',
      commitSha: 'abc',
      path: 'f.ts',
      line: 1,
      lineType: 'added',
      body: 'Why is this nullable?',
      createdAt: new Date().toISOString(),
      replies: [
        {
          id: 'r1',
          role: 'agent',
          body: 'Historical rows may lack the field.',
          createdAt: new Date().toISOString(),
        },
        {
          id: 'r2',
          role: 'reviewer',
          body: 'Please rename this handler to saveView',
          createdAt: new Date().toISOString(),
        },
      ],
    })
    assert.equal(intent, 'fix')
  })
})