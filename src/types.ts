export type LineType = 'added' | 'removed' | 'unchanged'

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
   * a single line. When set, must be <= `line` and share the same `lineType`.
   */
  startLine?: number
  lineType: LineType
  snippet?: string
  body: string
  createdAt: string
  resolved?: boolean
  resolvedAt?: string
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
}

export type CommitComment = {
  id: string
  kind: 'commit'
  commitSha: string
  body: string
  createdAt: string
  resolved?: boolean
  resolvedAt?: string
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

export type ReviewConfig = {
  baseBranch: string
  reviewBranch: string
}

export type StoredConfig = {
  baseBranch: string
  reviewBranch?: string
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
}

export type DiffStatCounts = {
  added: number
  removed: number
}

export type DiffLine = {
  type: 'added' | 'removed' | 'unchanged' | 'meta'
  content: string
  oldLine: number | null
  newLine: number | null
  /** On `meta` rows only. `scope` rows copy the source of the declaration that encloses a hunk. */
  kind?: 'scope'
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
export type DiffStrategy = 'structural' | 'lines'

/** What the server returns when no strategy is requested. */
export const DEFAULT_DIFF_STRATEGY: DiffStrategy = 'structural'

export const DIFF_STRATEGY_OPTIONS: { value: DiffStrategy; label: string; hint: string }[] = [
  {
    value: 'structural',
    label: 'Structural',
    hint: 'Pairs functions and classes by name first, so an inserted block does not split an edited one.',
  },
  { value: 'lines', label: 'Lines', hint: "Git's line-by-line diff." },
]
