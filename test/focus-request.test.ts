import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { shouldFocusComment } from '../src/focusRequest.js'

describe('shouldFocusComment', () => {
  const cases: {
    title: string
    request: number
    handledRequest: number
    focusCommentId: string | null
    fileCommentIds: string[]
    expected: boolean
  }[] = [
    {
      title: 'when the request is new and the comment is in this file then it focuses',
      request: 2,
      handledRequest: 1,
      focusCommentId: 'c1',
      fileCommentIds: ['c1', 'c2'],
      expected: true,
    },
    {
      title: 'when the request was already handled then it does not focus again',
      request: 2,
      handledRequest: 2,
      focusCommentId: 'c1',
      fileCommentIds: ['c1', 'c2'],
      expected: false,
    },
    {
      title: 'when the request is new but the comment is in another file then it does not focus',
      request: 2,
      handledRequest: 1,
      focusCommentId: 'c9',
      fileCommentIds: ['c1', 'c2'],
      expected: false,
    },
    {
      title: 'when the request is new but there is no comment to focus then it does not focus',
      request: 2,
      handledRequest: 1,
      focusCommentId: null,
      fileCommentIds: ['c1', 'c2'],
      expected: false,
    },
  ]

  for (const { title, request, handledRequest, focusCommentId, fileCommentIds, expected } of cases) {
    it(title, () => {
      const result = shouldFocusComment(request, handledRequest, focusCommentId, fileCommentIds)

      assert.equal(result, expected)
    })
  }

  it('when the comments reload with a new array after the jump then it does not jump again', () => {
    const handledRequest = 2
    const idsBeforeReload = ['c1', 'c2']
    const idsAfterReload = ['c1', 'c2']

    const beforeReload = shouldFocusComment(2, handledRequest, 'c1', idsBeforeReload)
    const afterReload = shouldFocusComment(2, handledRequest, 'c1', idsAfterReload)

    assert.equal(beforeReload, false)
    assert.equal(afterReload, false)
  })
})
