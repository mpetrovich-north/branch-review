import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { findRefreshedBase } from '../src/branchRefresh.js'
import type { BaseSuggestion } from '../src/types.js'

describe('findRefreshedBase', () => {
  it('when the suggested base differs from the current base then returns the suggested base', () => {
    const suggestion = buildSuggestion('feat/parent')

    const base = findRefreshedBase(suggestion, 'main')

    assert.equal(base, 'feat/parent')
  })

  it('when the suggested base equals the current base then returns null', () => {
    const suggestion = buildSuggestion('main')

    const base = findRefreshedBase(suggestion, 'main')

    assert.equal(base, null)
  })

  it('when there is no suggestion then returns null', () => {
    const base = findRefreshedBase(null, 'main')

    assert.equal(base, null)
  })

  it('when the suggested base is blank then returns null', () => {
    const suggestion = buildSuggestion('  ')

    const base = findRefreshedBase(suggestion, 'main')

    assert.equal(base, null)
  })
})

function buildSuggestion(baseBranch: string): BaseSuggestion {
  const suggestion: BaseSuggestion = { baseBranch, kind: 'stack', detail: 'test' }
  return suggestion
}
