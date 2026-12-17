import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  areAllCommitsReviewed,
  buildCommitFilterTabs,
  countUnreviewed,
  filterCommits,
  parseCommitFilter,
  planBulkReviewToggle,
  sumCommitStats,
  type CommitFilter,
} from '../src/commitFilter.js'

const commits = [{ sha: 'a' }, { sha: 'b' }, { sha: 'c' }]

describe('filterCommits', () => {
  const cases: {
    title: string
    filter: CommitFilter
    reviewed: string[]
    expected: string[]
  }[] = [
    {
      title: 'when the filter is all and some commits are reviewed then every commit is listed',
      filter: 'all',
      reviewed: ['b'],
      expected: ['a', 'b', 'c'],
    },
    {
      title: 'when the filter is unreviewed and some commits are reviewed then only unreviewed commits are listed in order',
      filter: 'unreviewed',
      reviewed: ['b'],
      expected: ['a', 'c'],
    },
    {
      title: 'when the filter is unreviewed and no commit is reviewed then every commit is listed',
      filter: 'unreviewed',
      reviewed: [],
      expected: ['a', 'b', 'c'],
    },
    {
      title: 'when the filter is unreviewed and every commit is reviewed then no commit is listed',
      filter: 'unreviewed',
      reviewed: ['a', 'b', 'c'],
      expected: [],
    },
    {
      title: 'when the filter is unreviewed and a reviewed sha is not in the list then it is ignored',
      filter: 'unreviewed',
      reviewed: ['zzz'],
      expected: ['a', 'b', 'c'],
    },
  ]

  for (const { title, filter, reviewed, expected } of cases) {
    it(title, () => {
      const result = filterCommits(commits, filter, new Set(reviewed))
      const shas = result.map((commit) => commit.sha)
      assert.deepEqual(shas, expected)
    })
  }
})

describe('countUnreviewed', () => {
  const cases: { title: string; reviewed: string[]; expected: number }[] = [
    { title: 'when no commit is reviewed then all commits count', reviewed: [], expected: 3 },
    { title: 'when one commit is reviewed then it does not count', reviewed: ['b'], expected: 2 },
    { title: 'when every commit is reviewed then the count is 0', reviewed: ['a', 'b', 'c'], expected: 0 },
    { title: 'when a reviewed sha is not in the list then it does not change the count', reviewed: ['zzz'], expected: 3 },
  ]

  for (const { title, reviewed, expected } of cases) {
    it(title, () => {
      const count = countUnreviewed(commits, new Set(reviewed))
      assert.equal(count, expected)
    })
  }
})

describe('sumCommitStats', () => {
  const statCommits = [
    { sha: 'a', isMerge: false, stats: { added: 10, removed: 2 } },
    { sha: 'm', isMerge: true, stats: { added: 0, removed: 0 } },
    { sha: 'c', isMerge: false, stats: { added: 5, removed: 7 } },
  ]

  const cases: {
    title: string
    reviewed: string[]
    expectedAll: { added: number; removed: number }
    expectedUnreviewed: { added: number; removed: number }
  }[] = [
    {
      title: 'when no commit is reviewed then the unreviewed total equals the all total',
      reviewed: [],
      expectedAll: { added: 15, removed: 9 },
      expectedUnreviewed: { added: 15, removed: 9 },
    },
    {
      title: 'when one commit is reviewed then the unreviewed total drops by that commit and the all total stays',
      reviewed: ['a'],
      expectedAll: { added: 15, removed: 9 },
      expectedUnreviewed: { added: 5, removed: 7 },
    },
    {
      title: 'when only the merge commit is reviewed then both totals stay equal',
      reviewed: ['m'],
      expectedAll: { added: 15, removed: 9 },
      expectedUnreviewed: { added: 15, removed: 9 },
    },
    {
      title: 'when every commit is reviewed then the unreviewed total is zero and the all total stays',
      reviewed: ['a', 'm', 'c'],
      expectedAll: { added: 15, removed: 9 },
      expectedUnreviewed: { added: 0, removed: 0 },
    },
  ]

  for (const { title, reviewed, expectedAll, expectedUnreviewed } of cases) {
    it(title, () => {
      const reviewedShas = new Set(reviewed)
      const allCommits = filterCommits(statCommits, 'all', reviewedShas)
      const unreviewedCommits = filterCommits(statCommits, 'unreviewed', reviewedShas)

      const allTotal = sumCommitStats(allCommits)
      const unreviewedTotal = sumCommitStats(unreviewedCommits)

      assert.deepEqual(allTotal, expectedAll)
      assert.deepEqual(unreviewedTotal, expectedUnreviewed)
    })
  }

  it('when there are no commits then the total is zero', () => {
    const total = sumCommitStats([])
    assert.deepEqual(total, { added: 0, removed: 0 })
  })
})

describe('parseCommitFilter', () => {
  const cases: { title: string; value: string | null; expected: CommitFilter }[] = [
    { title: 'when the value is all then it is all', value: 'all', expected: 'all' },
    { title: 'when the value is unreviewed then it is unreviewed', value: 'unreviewed', expected: 'unreviewed' },
    { title: 'when nothing is stored then it is all', value: null, expected: 'all' },
    { title: 'when the value is not a known filter then it is all', value: '1', expected: 'all' },
  ]

  for (const { title, value, expected } of cases) {
    it(title, () => {
      const filter = parseCommitFilter(value)
      assert.equal(filter, expected)
    })
  }
})

describe('areAllCommitsReviewed', () => {
  it('when no commits are listed then returns false', () => {
    const reviewed = new Set<string>()

    const result = areAllCommitsReviewed([], reviewed)

    assert.equal(result, false)
  })

  it('when no listed commit is reviewed then returns false', () => {
    const reviewed = new Set<string>()

    const result = areAllCommitsReviewed(commits, reviewed)

    assert.equal(result, false)
  })

  it('when only some listed commits are reviewed then returns false', () => {
    const reviewed = new Set(['a', 'c'])

    const result = areAllCommitsReviewed(commits, reviewed)

    assert.equal(result, false)
  })

  it('when every listed commit is reviewed then returns true', () => {
    const reviewed = new Set(['a', 'b', 'c'])

    const result = areAllCommitsReviewed(commits, reviewed)

    assert.equal(result, true)
  })
})

describe('planBulkReviewToggle', () => {
  it('when no listed commit is reviewed then marks every listed commit as reviewed', () => {
    const reviewed = new Set<string>()

    const plan = planBulkReviewToggle(commits, reviewed)

    assert.deepEqual(plan, { targetReviewed: true, shas: ['a', 'b', 'c'] })
  })

  it('when some listed commits are reviewed then marks only the unreviewed commits as reviewed', () => {
    const reviewed = new Set(['b'])

    const plan = planBulkReviewToggle(commits, reviewed)

    assert.deepEqual(plan, { targetReviewed: true, shas: ['a', 'c'] })
  })

  it('when every listed commit is reviewed then marks every listed commit as unreviewed', () => {
    const reviewed = new Set(['a', 'b', 'c'])

    const plan = planBulkReviewToggle(commits, reviewed)

    assert.deepEqual(plan, { targetReviewed: false, shas: ['a', 'b', 'c'] })
  })

  it('when no commits are listed then updates no commits', () => {
    const reviewed = new Set<string>()

    const plan = planBulkReviewToggle([], reviewed)

    assert.deepEqual(plan, { targetReviewed: true, shas: [] })
  })
})

describe('buildCommitFilterTabs', () => {
  it('when multiple commits exist then includes counts in both tab labels and aria labels', () => {
    const tabs = buildCommitFilterTabs(5, 2)

    assert.deepEqual(tabs, [
      {
        value: 'all',
        label: '5 All',
        title: 'Show all commits',
        ariaLabel: 'All, 5 commits',
      },
      {
        value: 'unreviewed',
        label: '2 Unreviewed',
        title: 'Show only unreviewed commits',
        ariaLabel: 'Unreviewed, 2 commits',
      },
    ])
  })

  it('when a count is one then uses singular commit in aria labels', () => {
    const tabs = buildCommitFilterTabs(1, 1)

    assert.equal(tabs[0]?.label, '1 All')
    assert.equal(tabs[0]?.ariaLabel, 'All, 1 commit')
    assert.equal(tabs[1]?.label, '1 Unreviewed')
    assert.equal(tabs[1]?.ariaLabel, 'Unreviewed, 1 commit')
  })
})
