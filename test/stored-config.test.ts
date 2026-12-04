import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { storedConfigSchema } from '../server/schema.js'

describe('storedConfigSchema', () => {
  it('when an older config names the removed mcp driver then the driver is treated as unset', () => {
    const parsed = storedConfigSchema.parse({
      baseBranch: 'main',
      reviewBranch: 'feat/x',
      autoApplyDriver: 'mcp',
    })
    assert.equal(parsed.autoApplyDriver, undefined)
    assert.equal(parsed.reviewBranch, 'feat/x')
  })

  it('when the config names claude then the driver is kept', () => {
    const parsed = storedConfigSchema.parse({ baseBranch: 'main', autoApplyDriver: 'claude' })
    assert.equal(parsed.autoApplyDriver, 'claude')
  })
})
