import type { CommitSummary } from './types'

export type CommitFilter = 'all' | 'unreviewed'

export const DEFAULT_COMMIT_FILTER: CommitFilter = 'all'

export function parseCommitFilter(value: string | null): CommitFilter {
  return value === 'unreviewed' ? 'unreviewed' : DEFAULT_COMMIT_FILTER
}

export function filterCommits<T extends Pick<CommitSummary, 'sha'>>(
  commits: T[],
  filter: CommitFilter,
  reviewedShas: ReadonlySet<string>,
): T[] {
  if (filter === 'all') {
    return commits
  }
  const unreviewed = commits.filter((commit) => !reviewedShas.has(commit.sha))
  return unreviewed
}

export function countUnreviewed(
  commits: Pick<CommitSummary, 'sha'>[],
  reviewedShas: ReadonlySet<string>,
): number {
  const unreviewed = filterCommits(commits, 'unreviewed', reviewedShas)
  return unreviewed.length
}
