import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  formatAddedLinesTitle,
  formatFileCountTitle,
  formatFileStatusTitle,
  formatRemovedLinesTitle,
} from '../src/diffStatLabels.js'

describe('formatAddedLinesTitle', () => {
  it('when count is 1 then returns singular line added label', () => {
    const label = formatAddedLinesTitle(1)

    assert.equal(label, '1 line added')
  })

  it('when count is greater than 1 then returns plural lines added label', () => {
    const label = formatAddedLinesTitle(12)

    assert.equal(label, '12 lines added')
  })

  it('when count is 0 then returns plural lines added label', () => {
    const label = formatAddedLinesTitle(0)

    assert.equal(label, '0 lines added')
  })

  it('when count is at least 1000 then formats with thousands separator', () => {
    const label = formatAddedLinesTitle(1234)

    assert.equal(label, '1,234 lines added')
  })
})

describe('formatRemovedLinesTitle', () => {
  it('when count is 1 then returns singular line removed label', () => {
    const label = formatRemovedLinesTitle(1)

    assert.equal(label, '1 line removed')
  })

  it('when count is greater than 1 then returns plural lines removed label', () => {
    const label = formatRemovedLinesTitle(4)

    assert.equal(label, '4 lines removed')
  })

  it('when count is 0 then returns plural lines removed label', () => {
    const label = formatRemovedLinesTitle(0)

    assert.equal(label, '0 lines removed')
  })

  it('when count is at least 1000 then formats with thousands separator', () => {
    const label = formatRemovedLinesTitle(2500)

    assert.equal(label, '2,500 lines removed')
  })
})

describe('formatFileCountTitle', () => {
  it('when count is 1 then returns singular file label', () => {
    const label = formatFileCountTitle(1)

    assert.equal(label, '1 file')
  })

  it('when count is greater than 1 then returns plural files label', () => {
    const label = formatFileCountTitle(3)

    assert.equal(label, '3 files')
  })

  it('when count is 0 then returns plural files label', () => {
    const label = formatFileCountTitle(0)

    assert.equal(label, '0 files')
  })
})

describe('formatFileStatusTitle', () => {
  it('when status is added then returns Added', () => {
    const label = formatFileStatusTitle('added')

    assert.equal(label, 'Added')
  })

  it('when status is deleted then returns Deleted', () => {
    const label = formatFileStatusTitle('deleted')

    assert.equal(label, 'Deleted')
  })

  it('when status is modified then returns Modified', () => {
    const label = formatFileStatusTitle('modified')

    assert.equal(label, 'Modified')
  })

  it('when status is renamed then returns Renamed', () => {
    const label = formatFileStatusTitle('renamed')

    assert.equal(label, 'Renamed')
  })
})
