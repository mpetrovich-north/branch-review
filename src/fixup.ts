type CommitMessage = { subject: string; body: string }

export const COMMENT_ID_TRAILER = /Applies review comment ([0-9A-Z]+)/

export function isFixupCommit(commit: CommitMessage): boolean {
  const foldable = isGitFixupCommit(commit) || isReviewFixCommit(commit)
  return foldable
}

export function isGitFixupCommit(commit: Pick<CommitMessage, 'subject'>): boolean {
  const fixup = /^fixup!\s+/.test(commit.subject)
  return fixup
}

export function isReviewFixCommit(commit: CommitMessage): boolean {
  const reviewFix = /^fix\(review\):/i.test(commit.subject) || COMMENT_ID_TRAILER.test(commit.body)
  return reviewFix
}
