import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { shortAgentLabel } from '../src/agentLabels.js'

describe('shortAgentLabel', () => {
  it('when the agent is cursor then returns Cursor', () => {
    const label = shortAgentLabel('cursor')

    assert.equal(label, 'Cursor')
  })

  it('when the agent is claude then returns Claude', () => {
    const label = shortAgentLabel('claude')

    assert.equal(label, 'Claude')
  })
})
