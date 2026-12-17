export type LineType = 'added' | 'removed' | 'unchanged'

export type CommentReply = {
  id: string
  role: 'reviewer' | 'agent'
  body: string
  createdAt: string
}

export type LineComment = {
  id: string
  kind: 'line'
  commitSha: string
  path: string
  /**
   * Last line of the range (inclusive). The comment thread is anchored under
   * this line. For a single-line comment, this is the only line.
   */
  line: number
  /**
   * First line of a multi-line range (inclusive). Omit when the comment covers
   * a single line. When `startLineType` is omitted, shares `lineType` and must
   * be <= `line`.
   */
  startLine?: number
  /**
   * Line type of `startLine` when a multi-line range spans different line types
   * (for example, `unchanged` or `removed` through `added`). Omit when it
   * matches `lineType`.
   */
  startLineType?: LineType
  lineType: LineType
  snippet?: string
  body: string
  createdAt: string
  resolved?: boolean
  resolvedAt?: string
  dispatched?: boolean
  dispatchedAt?: string
  autoApplyDueAt?: string
  autoApplyPaused?: boolean
  autoApplyPausedRemainingMs?: number
  applyingAt?: string
  agentReply?: string
  applyError?: string
  applyCommitSha?: string
  replies?: CommentReply[]
  lastReadAt?: string
}

export type FileComment = {
  id: string
  kind: 'file'
  commitSha: string
  path: string
  body: string
  createdAt: string
  resolved?: boolean
  resolvedAt?: string
  dispatched?: boolean
  dispatchedAt?: string
  autoApplyDueAt?: string
  autoApplyPaused?: boolean
  autoApplyPausedRemainingMs?: number
  applyingAt?: string
  agentReply?: string
  applyError?: string
  applyCommitSha?: string
  replies?: CommentReply[]
  lastReadAt?: string
}

export type CommitComment = {
  id: string
  kind: 'commit'
  commitSha: string
  body: string
  createdAt: string
  resolved?: boolean
  resolvedAt?: string
  dispatched?: boolean
  dispatchedAt?: string
  autoApplyDueAt?: string
  autoApplyPaused?: boolean
  autoApplyPausedRemainingMs?: number
  applyingAt?: string
  agentReply?: string
  applyError?: string
  applyCommitSha?: string
  replies?: CommentReply[]
  lastReadAt?: string
}

export type Comment = LineComment | FileComment | CommitComment

export type MessageEdit = {
  subject?: string
  body?: string
}

export type CommentsFile = {
  version: 1
  branch: string
  baseBranch: string
  updatedAt: string
  comments: Comment[]
  messageEdits: Record<string, MessageEdit>
  reviewedShas: string[]
}

/** Who applies review comments: an agent CLI the server runs. */
export type ApplyDriver = 'cursor' | 'claude'

export type ReviewConfig = {
  baseBranch: string
  reviewBranch: string
  autoApply?: boolean
  autoApplyDriver?: ApplyDriver
  autoApplyModel?: string
  autoApplyDelaySeconds?: number
  reviewTipSha?: string
  baseTipSha?: string
}

export type StoredConfig = {
  baseBranch: string
  reviewBranch?: string
  autoApply?: boolean
  autoApplyDriver?: ApplyDriver
  autoApplyModel?: string
  autoApplyDelaySeconds?: number
  reviewTipSha?: string
  baseTipSha?: string
}

export type DriverStatus = {
  driver: 'cursor' | 'claude'
  label: string
  installed: boolean
  command: string | null
  version: string | null
  signedIn: boolean | null
  summary: string
  hint: string | null
}

export type DriversReport = {
  drivers: DriverStatus[]
  suggested: ApplyDriver
}

export type CommitSummary = {
  sha: string
  shortSha: string
  subject: string
  body: string
  authorName: string
  authorEmail: string
  authoredAt: string
  isMerge: boolean
  stats: DiffStatCounts
  fileCount: number
}

export type DiffStatCounts = {
  added: number
  removed: number
}

/**
 * Unchanged lines that the diff hides between two hunks, or after the last
 * hunk. `from` and `to` are new-file line numbers (inclusive). A hidden line's
 * old-file number is its new-file number plus `oldShift`.
 */
export type DiffGap = {
  from: number
  to: number
  oldShift: number
  /** True for the gap after the last hunk, which has no hunk below it. */
  trailing?: boolean
}

/** What one click on a `dots` row reveals. */
export type DiffExpand = {
  /** `from` of the gap this row belongs to. */
  gapFrom: number
  /** The end of the hidden lines that the click reveals from. */
  edge: 'top' | 'bottom'
  /** How many lines a plain click reveals (capped at the expand step). */
  amount: number
  /** How many lines are still hidden on this edge (⌥-click reveals all). */
  remaining: number
}

export type DiffLine = {
  type: 'added' | 'removed' | 'unchanged' | 'meta'
  content: string
  oldLine: number | null
  newLine: number | null
  /**
   * On `meta` rows only. `gap` rows mark hidden lines (see `gap`). `scope` rows
   * copy the source of the declaration that encloses a hunk. `dots` rows are
   * made in the browser, from `gap` rows, and reveal hidden lines when clicked.
   */
  kind?: 'scope' | 'gap' | 'dots'
  gap?: DiffGap
  expand?: DiffExpand
}

export type DiffFile = {
  path: string
  oldPath: string | null
  status: 'added' | 'deleted' | 'modified' | 'renamed'
  lines: DiffLine[]
}

export type BaseSuggestion = {
  baseBranch: string
  kind: 'stack' | 'default' | 'upstream'
  detail: string
}

export type RepoInfo = {
  path: string
  name: string
}

export type MetaResponse = {
  repoPath: string
  checkedOutBranch: string | null
  config: StoredConfig | null
  branches: {
    local: string[]
    remote: string[]
  }
  defaultBaseBranch: string
  defaultReviewBranch: string | null
  suggestedBase: BaseSuggestion | null
}

/** How a file's diff is computed; chosen per file in the diff header. */
export type DiffStrategy = 'auto' | 'structural' | 'lines'

/** What the server returns when no strategy is requested. */
export const DEFAULT_DIFF_STRATEGY: DiffStrategy = 'auto'

export const DIFF_STRATEGY_OPTIONS: { value: DiffStrategy; label: string; hint: string }[] = [
  {
    value: 'auto',
    label: 'Auto',
    hint: 'Picks the cleaner of Structural and Lines for each file.',
  },
  {
    value: 'structural',
    label: 'Structural',
    hint: 'Pairs functions and classes by name first, so an inserted block does not split an edited one.',
  },
  { value: 'lines', label: 'Lines', hint: "Git's line-by-line diff (same idea as GitHub)." },
]
