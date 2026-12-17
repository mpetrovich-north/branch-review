import type { CommitSummary, DiffStatCounts } from './types'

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

export function sumCommitStats(commits: Pick<CommitSummary, 'stats'>[]): DiffStatCounts {
  let added = 0
  let removed = 0
  for (const commit of commits) {
    added += commit.stats.added
    removed += commit.stats.removed
  }
  return { added, removed }
}

export function areAllCommitsReviewed(
  commits: Pick<CommitSummary, 'sha'>[],
  reviewedShas: ReadonlySet<string>,
): boolean {
  if (commits.length === 0) {
    return false
  }
  const allReviewed = commits.every((commit) => reviewedShas.has(commit.sha))
  return allReviewed
}

export function planBulkReviewToggle(
  commits: Pick<CommitSummary, 'sha'>[],
  reviewedShas: ReadonlySet<string>,
): { targetReviewed: boolean; shas: string[] } {
  const allReviewed = areAllCommitsReviewed(commits, reviewedShas)
  const targetReviewed = !allReviewed
  const shas = commits
    .filter((commit) => reviewedShas.has(commit.sha) !== targetReviewed)
    .map((commit) => commit.sha)
  return { targetReviewed, shas }
}
