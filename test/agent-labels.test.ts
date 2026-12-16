import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { missingAgentMessage, shortAgentLabel } from '../src/agentLabels.js'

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

describe('missingAgentMessage', () => {
  it('when the agent is cursor then names the install command and the cursor-agent command', () => {
    const message = missingAgentMessage('cursor')

    assert.match(message, /^Cursor is not installed\./)
    assert.match(message, /curl https:\/\/cursor\.com\/install -fsS \| bash/)
    assert.match(message, /`cursor-agent`/)
  })

  it('when the agent is claude then names the install command and the claude command', () => {
    const message = missingAgentMessage('claude')

    assert.match(message, /^Claude is not installed\./)
    assert.match(message, /npm install -g @anthropic-ai\/claude-code/)
    assert.match(message, /`claude`/)
  })
})
