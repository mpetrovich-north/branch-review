const INTERNAL_PREFIX = 'branch-review/'

/** Agent worktrees and other tooling refs; never use as review or compare branch. */
export function isInternalReviewBranch(name: string): boolean {
  return name.startsWith(INTERNAL_PREFIX)
}