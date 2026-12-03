/** Agent worktrees and other tooling refs; never use as review or compare branch. */
export function isInternalReviewBranch(name: string): boolean {
  return name.startsWith('branch-review/')
}