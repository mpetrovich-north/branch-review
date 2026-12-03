import assert from 'node:assert/strict'
import { test } from 'node:test'
import { firstReadyComment } from '../server/apply/orchestrator.js'
import type { Comment } from '../server/schema.js'

type LineComment = Extract<Comment, { kind: 'line' }>

function comment(overrides: Partial<LineComment>): Comment {
  return {
    id: 'c1',
    kind: 'line',
    body: 'Why is this named Request?',
    commitSha: 'abc',
    path: 'foo.py',
    line: 1,
    lineType: 'added',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

test('when auto apply is off then dispatched comment is still next to run', () => {
  const next = firstReadyComment([
    comment({ id: 'open', dispatched: undefined }),
    comment({
      id: 'sent',
      dispatched: true,
      dispatchedAt: '2026-01-01T00:00:01.000Z',
    }),
  ])
  assert.equal(next?.id, 'sent')
})

test('when one comment is applying then queue waits', () => {
  const next = firstReadyComment([
    comment({
      id: 'busy',
      dispatched: true,
      applyingAt: '2026-01-01T00:00:02.000Z',
    }),
    comment({
      id: 'waiting',
      dispatched: true,
      dispatchedAt: '2026-01-01T00:00:03.000Z',
    }),
  ])
  assert.equal(next, null)
})