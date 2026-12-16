import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  countUnreviewed,
  filterCommits,
  parseCommitFilter,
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
