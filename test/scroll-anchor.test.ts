import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  computeCollapseScrollTop,
  computeScrollTop,
  findScrollAnchor,
  type SectionTop,
} from '../src/scrollAnchor.js'

describe('findScrollAnchor', () => {
  const cases: {
    title: string
    sections: SectionTop[]
    headerBottom: number
    expected: { path: string; offset: number } | null
  }[] = [
    {
      title: 'when there are no sections then there is no anchor',
      sections: [],
      headerBottom: 100,
      expected: null,
    },
    {
      title: 'when no section has reached the header then the first section is the anchor with a positive offset',
      sections: [
        { path: 'a.ts', top: 140 },
        { path: 'b.ts', top: 900 },
      ],
      headerBottom: 100,
      expected: { path: 'a.ts', offset: 40 },
    },
    {
      title: 'when the second section top is above the header then it is the anchor with a negative offset',
      sections: [
        { path: 'a.ts', top: -800 },
        { path: 'b.ts', top: 60 },
        { path: 'c.ts', top: 700 },
      ],
      headerBottom: 100,
      expected: { path: 'b.ts', offset: -40 },
    },
    {
      title: 'when a section top is within the slop below the header then it is the anchor',
      sections: [
        { path: 'a.ts', top: -800 },
        { path: 'b.ts', top: 101 },
      ],
      headerBottom: 100,
      expected: { path: 'b.ts', offset: 1 },
    },
    {
      title: 'when a long section covers the viewport then it stays the anchor with a large negative offset',
      sections: [
        { path: 'a.ts', top: -5000 },
        { path: 'b.ts', top: 4000 },
      ],
      headerBottom: 100,
      expected: { path: 'a.ts', offset: -5100 },
    },
  ]

  for (const { title, sections, headerBottom, expected } of cases) {
    it(title, () => {
      const anchor = findScrollAnchor(sections, headerBottom, 2)

      assert.deepEqual(anchor, expected)
    })
  }
})

describe('computeScrollTop', () => {
  const cases: {
    title: string
    scrollTop: number
    anchorOffset: number
    anchorSectionTop: number
    headerBottom: number
    expected: number
  }[] = [
    {
      title: 'when the anchor section is already at its offset then the scroll position stays',
      scrollTop: 1200,
      anchorOffset: -40,
      anchorSectionTop: 60,
      headerBottom: 100,
      expected: 1200,
    },
    {
      title: 'when the anchor section moved down the page then the scroll position grows by the same distance',
      scrollTop: 1200,
      anchorOffset: -40,
      anchorSectionTop: 2060,
      headerBottom: 100,
      expected: 3200,
    },
    {
      title: 'when the anchor section moved up the page then the scroll position shrinks by the same distance',
      scrollTop: 3200,
      anchorOffset: 25,
      anchorSectionTop: -875,
      headerBottom: 100,
      expected: 2200,
    },
    {
      title: 'when the new position is above the page top then the scroll position is zero',
      scrollTop: 100,
      anchorOffset: 0,
      anchorSectionTop: -500,
      headerBottom: 100,
      expected: 0,
    },
  ]

  for (const { title, scrollTop, anchorOffset, anchorSectionTop, headerBottom, expected } of cases) {
    it(title, () => {
      const nextScrollTop = computeScrollTop(scrollTop, anchorOffset, anchorSectionTop, headerBottom)

      assert.equal(nextScrollTop, expected)
    })
  }

  it('when the order changes and changes back then the scroll position returns to the start', () => {
    const headerBottom = 100
    const startScrollTop = 1500
    const anchorOffset = -300
    const anchorDocumentTopInFirstOrder = 1300
    const anchorDocumentTopInSecondOrder = 3000

    const secondOrderScrollTop = computeScrollTop(
      startScrollTop,
      anchorOffset,
      anchorDocumentTopInSecondOrder - startScrollTop,
      headerBottom,
    )
    const returnedScrollTop = computeScrollTop(
      secondOrderScrollTop,
      anchorOffset,
      anchorDocumentTopInFirstOrder - secondOrderScrollTop,
      headerBottom,
    )

    assert.equal(secondOrderScrollTop, 3200)
    assert.equal(returnedScrollTop, startScrollTop)
  })
})

describe('computeCollapseScrollTop', () => {
  const cases: {
    title: string
    scrollTop: number
    beforeHeaderTop: number
    afterHeaderTop: number
    stickyTop: number
    expected: number
  }[] = [
    {
      title: 'when the first file collapses at the top of the page then the scroll position stays at zero',
      scrollTop: 0,
      beforeHeaderTop: 182,
      afterHeaderTop: 182,
      stickyTop: 169,
      expected: 0,
    },
    {
      title: 'when a mid-screen file collapses in place then the scroll position does not move',
      scrollTop: 2883,
      beforeHeaderTop: 401,
      afterHeaderTop: 401,
      stickyTop: 169,
      expected: 2883,
    },
    {
      title: 'when scrolled partway down the first file with a stuck header then the header stays at the sticky top',
      scrollTop: 431,
      beforeHeaderTop: 169,
      afterHeaderTop: -249,
      stickyTop: 169,
      expected: 13,
    },
    {
      title: 'when scrolled partway down a later file with a stuck header then the header stays at the sticky top',
      scrollTop: 3533,
      beforeHeaderTop: 169,
      afterHeaderTop: -249,
      stickyTop: 169,
      expected: 3115,
    },
    {
      title: 'when a sticky header was partially pushed above the sticky top then it lands cleanly at the sticky top',
      scrollTop: 6000,
      beforeHeaderTop: 150,
      afterHeaderTop: -2700,
      stickyTop: 169,
      expected: 3131,
    },
    {
      title: 'when the target scroll position would be negative then the scroll position clamps to zero',
      scrollTop: 50,
      beforeHeaderTop: 169,
      afterHeaderTop: 50,
      stickyTop: 169,
      expected: 0,
    },
  ]

  for (const { title, scrollTop, beforeHeaderTop, afterHeaderTop, stickyTop, expected } of cases) {
    it(title, () => {
      const nextScrollTop = computeCollapseScrollTop(
        scrollTop,
        beforeHeaderTop,
        afterHeaderTop,
        stickyTop,
      )

      assert.equal(nextScrollTop, expected)
    })
  }
})
