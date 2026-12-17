import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

import { isInternalReviewBranch } from './internal-branches.js'
import { sortBranchNames } from './branch-sort.js'
import { chooseAutoDiffStrategy } from './auto-diff-strategy.js'
import { withHunkScopes } from './hunkScope.js'
import { structuralDiffLines } from './structuralDiff.js'

const execFileAsync = promisify(execFile)

export class GitError extends Error {
  readonly stderr?: string

  constructor(message: string, stderr?: string) {
    super(message)
    this.name = 'GitError'
    this.stderr = stderr
  }
}

async function git(repoPath: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', ['-C', repoPath, ...args], {
      maxBuffer: 32 * 1024 * 1024,
      encoding: 'utf8',
    })
    return stdout
  } catch (error) {
    const err = error as { stderr?: string; message?: string }
    throw new GitError(err.message ?? 'git command failed', err.stderr)
  }
}

export async function assertGitRepo(repoPath: string): Promise<void> {
  const out = await git(repoPath, ['rev-parse', '--is-inside-work-tree'])
  if (out.trim() !== 'true') {
    throw new GitError('Not a git repository')
  }
}

/** Absolute path of the git work tree that contains `repoPath`. */
export async function resolveGitToplevel(repoPath: string): Promise<string> {
  return (await git(repoPath, ['rev-parse', '--show-toplevel'])).trim()
}

/** Work tree root for any path inside a repo. `.branch-review/` lives here. */
export async function getRepoRoot(repoPath: string): Promise<string> {
  await assertGitRepo(repoPath)
  const root = await resolveGitToplevel(repoPath)
  if (!root) {
    throw new GitError('Could not resolve repository root')
  }
  return root
}

/** Branch checked out on disk, or null when HEAD is detached. */
export async function getCheckedOutBranch(repoPath: string): Promise<string | null> {
  const out = await git(repoPath, ['branch', '--show-current'])
  const branch = out.trim()
  return branch || null
}

export async function branchExists(repoPath: string, branch: string): Promise<boolean> {
  const refs = [
    `refs/heads/${branch}`,
    `refs/remotes/${branch}`,
    `refs/remotes/origin/${branch}`,
  ]
  for (const ref of refs) {
    try {
      await git(repoPath, ['rev-parse', '--verify', '--quiet', ref])
      return true
    } catch {
      continue
    }
  }
  return false
}

export async function resolveCommitish(repoPath: string, name: string): Promise<string> {
  try {
    return (await git(repoPath, ['rev-parse', '--verify', `${name}^{commit}`])).trim()
  } catch {
    try {
      return (await git(repoPath, ['rev-parse', '--verify', `origin/${name}^{commit}`])).trim()
    } catch (error) {
      const detail = error instanceof GitError ? error.stderr?.trim() : undefined
      throw new GitError(
        `Could not resolve branch '${name}' (local or origin/${name})`,
        detail,
      )
    }
  }
}

/** Returns the commit where `reviewRef` forked from `baseBranch`, so a rebase keeps the base fixed. */
export async function resolveForkPoint(
  repoPath: string,
  baseBranch: string,
  reviewRef: string,
): Promise<string> {
  const baseTip = await resolveCommitish(repoPath, baseBranch)
  const reviewTip = await resolveCommitish(repoPath, reviewRef)
  return (await git(repoPath, ['merge-base', baseTip, reviewTip])).trim()
}

/**
 * Finds a local branch whose tip matches `tipSha`.
 * When several match, prefers the name closest to `preferredName`.
 */
export async function findLocalBranchByTip(
  repoPath: string,
  tipSha: string,
  preferredName?: string,
): Promise<string | null> {
  const want = tipSha.trim().toLowerCase()
  if (!want) return null

  const out = await git(repoPath, [
    'for-each-ref',
    '--format=%(objectname) %(refname:short)',
    'refs/heads',
  ])
  const matches: string[] = []
  for (const line of out.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const space = trimmed.indexOf(' ')
    if (space < 0) continue
    const sha = trimmed.slice(0, space).toLowerCase()
    const name = trimmed.slice(space + 1)
    if (!name || isInternalReviewBranch(name)) continue
    if (sha === want || sha.startsWith(want) || want.startsWith(sha)) {
      matches.push(name)
    }
  }
  if (matches.length === 0) return null
  if (matches.length === 1) return matches[0]!

  const ranked = sortBranchNames(matches)
  if (!preferredName) return ranked[0]!

  let best = ranked[0]!
  let bestScore = -1
  for (const name of ranked) {
    let score = 0
    const limit = Math.min(name.length, preferredName.length)
    while (score < limit && name[score] === preferredName[score]) score += 1
    if (score > bestScore) {
      best = name
      bestScore = score
    }
  }
  return best
}

export type DiffStatCounts = {
  added: number
  removed: number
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

type CommitNumstat = {
  stats: DiffStatCounts
  fileCount: number
}

function parseNumstatLines(lines: string[]): CommitNumstat {
  let added = 0
  let removed = 0
  let fileCount = 0
  for (const line of lines) {
    const trimmed = line.trim()
    if (!trimmed) continue
    fileCount += 1
    const [addRaw, delRaw] = trimmed.split('\t')
    if (addRaw && addRaw !== '-') added += Number(addRaw)
    if (delRaw && delRaw !== '-') removed += Number(delRaw)
  }
  return { stats: { added, removed }, fileCount }
}

async function listCommitStatsBySha(
  repoPath: string,
  baseSha: string,
  reviewSha: string,
): Promise<Map<string, CommitNumstat>> {
  const stdout = await git(repoPath, [
    'log',
    '--reverse',
    '--numstat',
    '--format=%x1e%H',
    `${baseSha}..${reviewSha}`,
  ])
  const map = new Map<string, CommitNumstat>()
  for (const chunk of stdout.split('\x1e')) {
    const lines = chunk.split('\n').map((l) => l.trim()).filter(Boolean)
    if (lines.length === 0) continue
    const sha = lines[0]!
    map.set(sha, parseNumstatLines(lines.slice(1)))
  }
  return map
}

export async function listCommitsNotInBase(
  repoPath: string,
  baseBranch: string,
  reviewBranch: string,
): Promise<CommitSummary[]> {
  const baseSha = await resolveCommitish(repoPath, baseBranch)
  const reviewSha = await resolveCommitish(repoPath, reviewBranch)
  const format = ['%H', '%h', '%s', '%b', '%an', '%ae', '%aI', '%P'].join('%x1f') + '%x1e'
  const [stdout, statsBySha] = await Promise.all([
    git(repoPath, [
      'log',
      '--reverse',
      `--format=${format}`,
      `${baseSha}..${reviewSha}`,
    ]),
    listCommitStatsBySha(repoPath, baseSha, reviewSha),
  ])

  const records = stdout.split('\x1e').map((r) => r.trim()).filter(Boolean)
  return records.map((record) => {
    const [sha, shortSha, subject, body, authorName, authorEmail, authoredAt, parents] =
      record.split('\x1f')
    const parentCount = (parents ?? '').trim().split(/\s+/).filter(Boolean).length
    const numstat = statsBySha.get(sha!) ?? { stats: { added: 0, removed: 0 }, fileCount: 0 }
    return {
      sha,
      shortSha,
      subject,
      body: (body ?? '').replace(/\n+$/, ''),
      authorName,
      authorEmail,
      authoredAt,
      isMerge: parentCount > 1,
      stats: numstat.stats,
      fileCount: numstat.fileCount,
    }
  })
}

export type DiffLineType = 'added' | 'removed' | 'unchanged' | 'meta'

export type DiffLine = {
  type: DiffLineType
  content: string
  oldLine: number | null
  newLine: number | null
  /**
   * On `meta` rows only. `gap` rows mark hidden lines (see `gap`). `scope` rows
   * copy the source of the declaration that encloses a hunk.
   */
  kind?: 'scope' | 'gap'
  gap?: DiffGap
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

export type DiffFile = {
  path: string
  oldPath: string | null
  status: 'added' | 'deleted' | 'modified' | 'renamed'
  lines: DiffLine[]
}

/**
 * Diff strategies a client can request. `auto` (the default) compares
 * `structural` and `lines` per file (see auto-diff-strategy.ts). `structural`
 * pairs declarations by name before diffing lines (see structuralDiff.ts).
 * `lines` is git's own line diff.
 */
export const DIFF_STRATEGIES = ['auto', 'structural', 'lines'] as const

export type DiffStrategy = (typeof DIFF_STRATEGIES)[number]

export function isDiffStrategy(value: unknown): value is DiffStrategy {
  return typeof value === 'string' && (DIFF_STRATEGIES as readonly string[]).includes(value)
}

export type CommitDiffOptions = {
  strategy?: DiffStrategy
  /** Limit the diff to one file; include `oldPath` so renames stay renames. */
  path?: string
  oldPath?: string | null
}

/** Subject and body of one commit, or null when the SHA is missing. */
export async function getCommitMessage(
  repoPath: string,
  sha: string,
): Promise<{ subject: string; body: string } | null> {
  try {
    const out = await git(repoPath, ['show', '-s', '--format=%s%x00%b', sha])
    const nul = out.indexOf('\0')
    const subject = (nul >= 0 ? out.slice(0, nul) : out).trim()
    const body = (nul >= 0 ? out.slice(nul + 1) : '').replace(/\n+$/, '')
    return { subject, body }
  } catch {
    return null
  }
}

export async function getCommitDiff(
  repoPath: string,
  sha: string,
  options: CommitDiffOptions = {},
): Promise<DiffFile[]> {
  const { strategy = 'auto', path, oldPath } = options
  const args = ['show', '--format=', '--unified=3', '--find-renames', sha]
  if (path) {
    args.push('--', path)
    if (oldPath && oldPath !== path) args.push(oldPath)
  }
  const parsed = parseUnifiedDiff(await git(repoPath, args))
  const files =
    strategy === 'lines'
      ? parsed
      : await mapWithLimit(parsed, STRUCTURAL_CONCURRENCY, (file) =>
          applyDiffStrategy(repoPath, sha, file, strategy),
        )
  const scoped = await mapWithLimit(files, STRUCTURAL_CONCURRENCY, (file) =>
    scopeFileHunks(repoPath, sha, file),
  )
  return scoped
}

/** Each structural file costs two `git show` processes; cap how many run at once. */
const STRUCTURAL_CONCURRENCY = 8

/**
 * Marks the hidden lines around each hunk of a text file, and adds the
 * enclosing declaration to each hunk, so a hunk shows its method even when the
 * method is out of view. A deleted file has one hunk with no hidden lines, so
 * it is returned as it is.
 */
async function scopeFileHunks(repoPath: string, sha: string, file: DiffFile): Promise<DiffFile> {
  if (file.status === 'deleted') return file
  const hasHunks = file.lines.some((line) => line.type === 'meta' && line.content.startsWith('@@'))
  if (!hasHunks) return file
  const text = await getCommitFileSource(repoPath, sha, file.path, 'new')
  if (text === null || text.includes('\0')) return file
  const fileLines = text.split(/\r?\n/)
  if (fileLines.at(-1) === '') fileLines.pop()
  return { ...file, lines: withHunkScopes(file.lines, fileLines) }
}

async function mapWithLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length)
  let next = 0
  const worker = async () => {
    while (next < items.length) {
      const index = next
      next += 1
      results[index] = await fn(items[index]!)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

/**
 * Re-diffs a modified or renamed text file with the structural differ when
 * `strategy` is `'structural'` or when `'auto'` picks structural over git's
 * line diff. Falls back to git's diff when a side is missing (added/deleted
 * file) or the file looks binary.
 */
async function applyDiffStrategy(
  repoPath: string,
  sha: string,
  file: DiffFile,
  strategy: 'auto' | 'structural',
): Promise<DiffFile> {
  if (file.status === 'added' || file.status === 'deleted') return file
  const [oldText, newText] = await Promise.all([
    getCommitFileSource(repoPath, sha, file.oldPath ?? file.path, 'old'),
    getCommitFileSource(repoPath, sha, file.path, 'new'),
  ])
  if (oldText === null || newText === null) return file
  const isBinary = oldText.includes('\0') || newText.includes('\0')
  if (isBinary) return file
  const structuralLines = structuralDiffLines(oldText, newText)
  if (structuralLines.length === 0) return file
  if (strategy === 'structural') {
    return { ...file, lines: structuralLines }
  }
  const chosen = chooseAutoDiffStrategy({
    path: file.path,
    status: file.status,
    linesDiff: file.lines,
    structuralDiff: structuralLines,
    isBinary,
  })
  return chosen === 'structural' ? { ...file, lines: structuralLines } : file
}

/**
 * Full text of a file on one side of a commit: `new` is the file at the commit,
 * `old` is the file at its first parent. Returns null when the file does not
 * exist on that side (added/deleted file, root commit) or git cannot read it.
 * The client uses this to highlight a diff with the whole file as context.
 */
export async function getCommitFileSource(
  repoPath: string,
  sha: string,
  filePath: string,
  side: 'old' | 'new',
): Promise<string | null> {
  const rev = side === 'new' ? `${sha}:${filePath}` : `${sha}^:${filePath}`
  try {
    return await git(repoPath, ['show', rev])
  } catch {
    return null
  }
}

export function parseUnifiedDiff(diffText: string): DiffFile[] {
  const files: DiffFile[] = []
  const chunks = diffText.split(/^diff --git /m).filter(Boolean)

  for (const chunk of chunks) {
    const lines = chunk.split('\n')
    // The newline that ends the chunk leaves an empty last element. It is not a context line.
    if (lines.at(-1) === '') lines.pop()
    const header = lines[0] ?? ''
    const match = /^a\/(.+) b\/(.+)$/.exec(header)
    if (!match) continue

    let oldPath = match[1]
    let newPath = match[2]
    let status: DiffFile['status'] = 'modified'

    for (const line of lines) {
      if (line.startsWith('new file mode')) status = 'added'
      if (line.startsWith('deleted file mode')) status = 'deleted'
      if (line.startsWith('rename from ')) {
        status = 'renamed'
        oldPath = line.slice('rename from '.length)
      }
      if (line.startsWith('rename to ')) {
        newPath = line.slice('rename to '.length)
      }
    }

    const path = status === 'deleted' ? oldPath : newPath
    const fileLines: DiffLine[] = []
    let oldLine = 0
    let newLine = 0

    for (const line of lines) {
      if (line.startsWith('@@')) {
        const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@(.*)$/.exec(line)
        if (!hunk) continue
        oldLine = Number(hunk[1])
        newLine = Number(hunk[2])
        fileLines.push({
          type: 'meta',
          content: line,
          oldLine: null,
          newLine: null,
        })
        continue
      }

      if (
        line.startsWith('diff --git') ||
        line.startsWith('index ') ||
        line.startsWith('--- ') ||
        line.startsWith('+++ ') ||
        line.startsWith('old mode') ||
        line.startsWith('new mode') ||
        line.startsWith('deleted file mode') ||
        line.startsWith('new file mode') ||
        line.startsWith('similarity index') ||
        line.startsWith('rename from') ||
        line.startsWith('rename to')
      ) {
        continue
      }

      if (line.startsWith('+')) {
        fileLines.push({
          type: 'added',
          content: line.slice(1),
          oldLine: null,
          newLine: newLine,
        })
        newLine += 1
      } else if (line.startsWith('-')) {
        fileLines.push({
          type: 'removed',
          content: line.slice(1),
          oldLine: oldLine,
          newLine: null,
        })
        oldLine += 1
      } else if (line.startsWith('\\')) {
        fileLines.push({
          type: 'meta',
          content: line,
          oldLine: null,
          newLine: null,
        })
      } else if (line.startsWith(' ') || line === '') {
        const content = line.startsWith(' ') ? line.slice(1) : line
        fileLines.push({
          type: 'unchanged',
          content,
          oldLine: oldLine,
          newLine: newLine,
        })
        oldLine += 1
        newLine += 1
      }
    }

    files.push({
      path,
      oldPath: oldPath === newPath ? null : oldPath,
      status,
      lines: fileLines,
    })
  }

  return files
}

/** Local heads and remote-tracking branches (full names such as `origin/main`). */
export type BranchLists = {
  local: string[]
  remote: string[]
}

/**
 * Which remote branches to list: those whose tip commit the current git user
 * authored (plus the remote default branch), all of them, or none.
 */
export type RemoteBranchFilter = 'mine' | 'all' | 'none'

export function isRemoteBranchFilter(value: unknown): value is RemoteBranchFilter {
  return value === 'mine' || value === 'all' || value === 'none'
}

type RemoteRef = {
  name: string
  authorEmail: string
  authorName: string
}

type GitUser = {
  email: string | null
  name: string | null
}

export async function listBranches(
  repoPath: string,
  remotes: RemoteBranchFilter = 'mine',
  keptRemotes: string[] = [],
): Promise<BranchLists> {
  const localOut = await git(repoPath, [
    'for-each-ref',
    '--format=%(refname:short)',
    'refs/heads',
  ])
  const localNames = localOut
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
  const local = sortBranchNames(localNames.filter((name) => !isInternalReviewBranch(name)))
  const remote =
    remotes === 'none' ? [] : await listRemoteBranches(repoPath, remotes, keptRemotes)

  return { local, remote }
}

async function listRemoteBranches(
  repoPath: string,
  filter: Exclude<RemoteBranchFilter, 'none'>,
  keptRemotes: string[],
): Promise<string[]> {
  const refs = await listRemoteRefs(repoPath)
  const headTarget = await findRemoteHeadTarget(repoPath)
  const defaultName = findDefaultRemoteBranch(headTarget, refs)
  const user = filter === 'mine' ? await findGitUser(repoPath) : null
  const wanted = refs.filter(
    (ref) =>
      filter === 'all' ||
      ref.name === defaultName ||
      keptRemotes.includes(ref.name) ||
      isAuthoredBy(ref, user),
  )
  const names = wanted
    .map((ref) => ref.name)
    .filter((name) => !isInternalReviewBranch(name.slice(name.indexOf('/') + 1)))
  const others = sortBranchNames(names.filter((name) => name !== defaultName))
  const remote = defaultName && names.includes(defaultName) ? [defaultName, ...others] : others
  return remote
}

async function listRemoteRefs(repoPath: string): Promise<RemoteRef[]> {
  const out = await git(repoPath, [
    'for-each-ref',
    '--format=%(refname)%09%(authoremail)%09%(authorname)',
    'refs/remotes',
  ])
  const refs: RemoteRef[] = []
  for (const line of out.split('\n')) {
    const [refname, email, authorName] = line.split('\t')
    const name = refname?.trim().slice('refs/remotes/'.length)
    if (!name || name.endsWith('/HEAD')) continue
    const authorEmail = (email ?? '').replace(/^<|>$/g, '')
    refs.push({ name, authorEmail, authorName: authorName ?? '' })
  }
  return refs
}

async function findRemoteHeadTarget(repoPath: string): Promise<string | null> {
  try {
    const target = (
      await git(repoPath, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])
    ).trim()
    return target || null
  } catch {
    return null
  }
}

function findDefaultRemoteBranch(headTarget: string | null, refs: RemoteRef[]): string | null {
  const names = refs.map((ref) => ref.name)
  const candidates = [headTarget, 'origin/main', 'origin/master']
  const found = candidates.find((name) => name !== null && names.includes(name))
  return found ?? null
}

async function findGitUser(repoPath: string): Promise<GitUser> {
  const email = await findConfigValue(repoPath, 'user.email')
  const name = await findConfigValue(repoPath, 'user.name')
  return { email, name }
}

async function findConfigValue(repoPath: string, key: string): Promise<string | null> {
  try {
    const value = (await git(repoPath, ['config', '--get', key])).trim()
    return value || null
  } catch {
    return null
  }
}

function isAuthoredBy(ref: RemoteRef, user: GitUser | null): boolean {
  if (!user) return false
  if (user.email) return ref.authorEmail.toLowerCase() === user.email.toLowerCase()
  if (user.name) return ref.authorName.toLowerCase() === user.name.toLowerCase()
  return false
}

export async function detectDefaultBranch(repoPath: string): Promise<string> {
  try {
    const sym = (await git(repoPath, ['symbolic-ref', 'refs/remotes/origin/HEAD'])).trim()
    const short = sym.replace(/^refs\/remotes\/origin\//, '')
    if (short) return short
  } catch {
    // fall through
  }
  for (const name of ['main', 'master']) {
    if (await branchExists(repoPath, name)) return name
  }
  return 'main'
}

export type BaseSuggestion = {
  baseBranch: string
  kind: 'stack' | 'default' | 'upstream'
  detail: string
}

/**
 * Infer a PR-style base for reviewBranch without checking it out.
 * Prefers: upstream tracking → nearest stacked local parent → default branch.
 */
export async function inferStackBaseBranch(
  repoPath: string,
  reviewBranch: string,
): Promise<BaseSuggestion | null> {
  const defaultBranch = await detectDefaultBranch(repoPath)

  let reviewSha: string
  try {
    reviewSha = await resolveCommitish(repoPath, reviewBranch)
  } catch {
    return null
  }

  try {
    const upstream = (
      await git(repoPath, ['rev-parse', '--abbrev-ref', `${reviewBranch}@{upstream}`])
    ).trim()
    const name = upstream.replace(/^origin\//, '')
    const isUsable =
      name &&
      name !== reviewBranch &&
      (await branchExists(repoPath, name)) &&
      (name === defaultBranch || (await isAncestorOf(repoPath, name, reviewSha)))
    if (isUsable) {
      return {
        baseBranch: name,
        kind: name === defaultBranch ? 'default' : 'upstream',
        detail: `tracks ${upstream}`,
      }
    }
  } catch {
    // no upstream configured
  }

  let defaultSha: string
  try {
    defaultSha = await resolveCommitish(repoPath, defaultBranch)
  } catch {
    return {
      baseBranch: defaultBranch,
      kind: 'default',
      detail: `default branch ${defaultBranch}`,
    }
  }

  const stackedLocals = filterCandidateLocalBranches(
    await listMergedLocalBranches(repoPath, reviewSha, defaultSha),
    reviewBranch,
    reviewSha,
  )

  let candidateLocals = stackedLocals
  if (candidateLocals.length === 0) {
    const defaultIsAncestor = await isAncestorOf(repoPath, defaultBranch, reviewSha)
    if (defaultIsAncestor) {
      return {
        baseBranch: defaultBranch,
        kind: 'default',
        detail: `default branch ${defaultBranch}`,
      }
    }
    candidateLocals = filterCandidateLocalBranches(
      await listMergedLocalBranches(repoPath, reviewSha),
      reviewBranch,
      reviewSha,
    )
  }

  const cands = await scoreBaseCandidates(repoPath, candidateLocals, defaultSha, reviewSha)

  if (cands.length === 0) {
    return {
      baseBranch: defaultBranch,
      kind: 'default',
      detail: `no stacked parent found; using ${defaultBranch}`,
    }
  }

  cands.sort((a, b) => b.fromDefault - a.fromDefault || a.ahead - b.ahead)
  const best = cands[0]!
  if (best.name === defaultBranch) {
    return {
      baseBranch: defaultBranch,
      kind: 'default',
      detail: `default branch ${defaultBranch}`,
    }
  }

  return {
    baseBranch: best.name,
    kind: 'stack',
    detail: `${best.ahead} commit(s) ahead of ${best.name}`,
  }
}

type LocalBranchRef = { name: string; tip: string }
type BaseCandidate = { name: string; fromDefault: number; ahead: number }

async function listMergedLocalBranches(
  repoPath: string,
  mergedIntoSha: string,
  notMergedIntoSha?: string,
): Promise<LocalBranchRef[]> {
  const args = ['for-each-ref', `--merged=${mergedIntoSha}`]
  if (notMergedIntoSha) {
    args.push(`--no-merged=${notMergedIntoSha}`)
  }
  args.push('--format=%(refname:short)\t%(objectname)', 'refs/heads')
  const raw = await git(repoPath, args)
  const branches: LocalBranchRef[] = []
  for (const line of raw.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const [name, tip] = trimmed.split('\t')
    if (name && tip) {
      branches.push({ name, tip })
    }
  }
  return branches
}

function filterCandidateLocalBranches(
  branches: LocalBranchRef[],
  reviewBranch: string,
  reviewSha: string,
): LocalBranchRef[] {
  const filtered = branches.filter(
    ({ name, tip }) => name !== reviewBranch && !isInternalReviewBranch(name) && tip !== reviewSha,
  )
  return filtered
}

async function scoreBaseCandidates(
  repoPath: string,
  branches: LocalBranchRef[],
  defaultSha: string,
  reviewSha: string,
): Promise<BaseCandidate[]> {
  const scored = await Promise.all(
    branches.map(async ({ name, tip }): Promise<BaseCandidate | null> => {
      try {
        const [fromDefaultRaw, aheadRaw] = await Promise.all([
          git(repoPath, ['rev-list', '--count', `${defaultSha}..${tip}`]),
          git(repoPath, ['rev-list', '--count', `${tip}..${reviewSha}`]),
        ])
        const fromDefault = Number(fromDefaultRaw.trim())
        const ahead = Number(aheadRaw.trim())
        if (ahead === 0) return null
        return { name, fromDefault, ahead }
      } catch {
        return null
      }
    }),
  )
  const candidates = scored.filter((cand): cand is BaseCandidate => cand !== null)
  return candidates
}

async function isAncestorOf(repoPath: string, branch: string, sha: string): Promise<boolean> {
  try {
    const tip = await resolveCommitish(repoPath, branch)
    await git(repoPath, ['merge-base', '--is-ancestor', tip, sha])
    return true
  } catch {
    return false
  }
}
