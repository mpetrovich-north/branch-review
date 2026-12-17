import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { getRepoRoot, resolveForkPoint } from '../git.js'
import {
  listCommitsNotInBase,
  resolveCommitish,
  type CommitSummary,
} from '../git.js'
import {
  isConfigReady,
  mutateComments,
  readComments,
  readConfig,
  writeConfig,
} from '../review-store.js'
import type { Comment, CommentsFile, MessageEdit, ReviewConfig } from '../schema.js'
import { withRepoApplyLock } from './orchestrator.js'
import {
  applyPlanReportToCommentsFile,
  openCommentsToApply,
  publishRewrittenBranch,
  runPlanInWorktree,
  type WorktreePlanRun,
} from './planner.js'
import { reanchorLineCommentsOnCommits } from './reanchor-line-comments.js'
import { ensurePlanWorktree } from './worktree.js'

const execFileAsync = promisify(execFile)

const FIXUP_SUBJECT = /^fixup!\s+/
const REVIEW_FIX_SUBJECT = /^fix\(review\):/i
const COMMENT_ID_TRAILER = /Applies review comment ([0-9A-Z]+)/

/** Raised when rebasing fix-up commits hits a conflict. Nothing was applied. */
export class RebaseConflictError extends Error {
  readonly status = 409
}

export function isGitFixupCommit(commit: Pick<CommitSummary, 'subject'>): boolean {
  const isFixup = FIXUP_SUBJECT.test(commit.subject)
  return isFixup
}

export function isReviewFixCommit(commit: CommitSummary): boolean {
  if (REVIEW_FIX_SUBJECT.test(commit.subject)) {
    return true
  }
  const hasTrailer = COMMENT_ID_TRAILER.test(commit.body)
  return hasTrailer
}

export function isFoldableFixCommit(commit: CommitSummary): boolean {
  if (isReviewFixCommit(commit)) {
    return true
  }
  const isFixup = isGitFixupCommit(commit)
  return isFixup
}

function escapeRebaseSubject(subject: string): string {
  return subject.replace(/#/g, '\\#')
}

function indexBySha(commits: CommitSummary[]): Map<string, number> {
  const map = new Map<string, number>()
  commits.forEach((commit, index) => {
    map.set(commit.sha, index)
  })
  return map
}

function commentTargetSha(
  fix: CommitSummary,
  byId: Map<string, Comment>,
  byApplySha: Map<string, Comment>,
  branchShas: Set<string>,
): string | undefined {
  const trailer = fix.body.match(COMMENT_ID_TRAILER)
  if (trailer?.[1]) {
    const comment = byId.get(trailer[1])
    if (comment?.commitSha && branchShas.has(comment.commitSha)) {
      return comment.commitSha
    }
  }
  const comment = byApplySha.get(fix.sha)
  if (comment?.commitSha && branchShas.has(comment.commitSha)) {
    return comment.commitSha
  }
  return undefined
}

function resolveGitFixupTargetSha(
  commits: CommitSummary[],
  fixCommit: CommitSummary,
  fixShaSet: Set<string>,
): string | undefined {
  const targetQuery = fixCommit.subject.replace(/^(?:fixup!\s+)+/, '').trim()
  if (targetQuery === '') {
    return undefined
  }

  const fixIndex = commits.findIndex((commit) => commit.sha === fixCommit.sha)
  if (fixIndex <= 0) {
    return undefined
  }

  const preceding = commits
    .slice(0, fixIndex)
    .filter((commit) => !fixShaSet.has(commit.sha))

  for (let i = preceding.length - 1; i >= 0; i--) {
    const candidate = preceding[i]!
    if (candidate.subject === targetQuery) {
      return candidate.sha
    }
  }

  for (let i = preceding.length - 1; i >= 0; i--) {
    const candidate = preceding[i]!
    if (candidate.subject.startsWith(targetQuery)) {
      return candidate.sha
    }
  }

  if (/^[0-9a-f]{7,40}$/i.test(targetQuery)) {
    const lowered = targetQuery.toLowerCase()
    const shaMatches = preceding.filter((candidate) =>
      candidate.sha.toLowerCase().startsWith(lowered),
    )
    if (shaMatches.length === 1) {
      return shaMatches[0]!.sha
    }
  }

  return undefined
}

function directFixTargetSha(
  fix: CommitSummary,
  commits: CommitSummary[],
  fixShaSet: Set<string>,
  byId: Map<string, Comment>,
  byApplySha: Map<string, Comment>,
  branchShas: Set<string>,
): string | undefined {
  if (isReviewFixCommit(fix)) {
    const reviewTarget = commentTargetSha(fix, byId, byApplySha, branchShas)
    return reviewTarget
  }
  if (isGitFixupCommit(fix)) {
    const gitTarget = resolveGitFixupTargetSha(commits, fix, fixShaSet)
    return gitTarget
  }
  return undefined
}

/**
 * Maps each foldable fix commit sha (`fix(review):` or `fixup!`) to the non-fix
 * branch commit it should fold into. Walks chained fix targets so fold never
 * aims at a commit that will be dropped.
 */
export function resolveReviewFixTargets(
  commits: CommitSummary[],
  fixCommits: CommitSummary[],
  comments: Comment[],
): Map<string, string> {
  const byId = new Map(comments.map((c) => [c.id, c]))
  const byApplySha = new Map<string, Comment>()
  for (const comment of comments) {
    if (comment.applyCommitSha) {
      byApplySha.set(comment.applyCommitSha, comment)
    }
  }

  const branchShas = new Set(commits.map((c) => c.sha))
  const fixShaSet = new Set(fixCommits.map((c) => c.sha))
  const fixBySha = new Map(fixCommits.map((c) => [c.sha, c]))
  const index = indexBySha(commits)
  const targets = new Map<string, string>()

  for (const fix of fixCommits) {
    let targetSha = directFixTargetSha(fix, commits, fixShaSet, byId, byApplySha, branchShas)

    if (!targetSha) {
      throw new Error(
        `Could not find a branch commit to fold fixup commit ${fix.shortSha} ("${fix.subject}") into. ` +
          'Ensure the original commit is still on this branch.',
      )
    }

    const seen = new Set<string>([fix.sha])
    while (fixShaSet.has(targetSha)) {
      if (seen.has(targetSha)) {
        throw new Error(
          `Review fix ${fix.shortSha} has a circular fold target through ${targetSha.slice(0, 7)}.`,
        )
      }
      seen.add(targetSha)
      const nestedFix = fixBySha.get(targetSha)
      if (!nestedFix) {
        throw new Error(
          `Review fix ${fix.shortSha} targets missing fix commit ${targetSha.slice(0, 7)}.`,
        )
      }
      const nestedTarget = directFixTargetSha(
        nestedFix,
        commits,
        fixShaSet,
        byId,
        byApplySha,
        branchShas,
      )
      if (!nestedTarget) {
        throw new Error(
          `Could not resolve fold target for nested review fix ${nestedFix.shortSha}.`,
        )
      }
      targetSha = nestedTarget
    }

    const targetIndex = index.get(targetSha)
    const fixIndex = index.get(fix.sha)
    if (targetIndex === undefined || fixIndex === undefined || targetIndex >= fixIndex) {
      throw new Error(
        `Review fix ${fix.shortSha} must come after its target commit ${targetSha.slice(0, 7)} on the branch.`,
      )
    }

    targets.set(fix.sha, targetSha)
  }

  return targets
}

export type ApplyOrder = 'fixups-first' | 'comments-first'

/**
 * Decides whether fix-up commits should fold before open comments run, or after.
 *
 * - When an open comment sits directly on a fix-up commit, run comments first so
 *   the agent sees that commit before it folds away.
 * - When an open comment sits on a commit with a later fix-up that touches the
 *   same path (or is a commit comment on that commit, or touches a path changed
 *   by an earlier-targeted fix-up), fold fix-ups first so the agent works on the
 *   updated code without a later fold conflict.
 * - Otherwise run comments first.
 */
export function decideApplyOrder(input: {
  commits: CommitSummary[]
  fixCommits: CommitSummary[]
  fixTargetBySha: Map<string, string>
  fixPathsBySha: Map<string, string[]>
  openComments: Comment[]
}): ApplyOrder {
  const fixCommitShas = new Set(input.fixCommits.map((commit) => commit.sha))
  for (const comment of input.openComments) {
    if (fixCommitShas.has(comment.commitSha)) {
      return 'comments-first'
    }
  }

  const commitIndex = indexBySha(input.commits)
  const fixupsByTarget = new Map<string, CommitSummary[]>()
  for (const fix of input.fixCommits) {
    const targetSha = input.fixTargetBySha.get(fix.sha)
    if (!targetSha) continue
    const list = fixupsByTarget.get(targetSha) ?? []
    list.push(fix)
    fixupsByTarget.set(targetSha, list)
  }

  for (const comment of input.openComments) {
    const laterFixups = fixupsByTarget.get(comment.commitSha) ?? []
    if (laterFixups.length > 0) {
      if (comment.kind === 'commit') {
        return 'fixups-first'
      }
      const overlapsPath = laterFixups.some((fix) => {
        const paths = input.fixPathsBySha.get(fix.sha) ?? []
        return paths.includes(comment.path)
      })
      if (overlapsPath) {
        return 'fixups-first'
      }
    }

    if (comment.kind === 'line' || comment.kind === 'file') {
      const commentCommitIdx = commitIndex.get(comment.commitSha)
      if (commentCommitIdx === undefined) continue
      const earlierOverlap = input.fixCommits.some((fix) => {
        const targetSha = input.fixTargetBySha.get(fix.sha)
        if (!targetSha) return false
        const targetIdx = commitIndex.get(targetSha)
        if (targetIdx === undefined || targetIdx >= commentCommitIdx) return false
        const paths = input.fixPathsBySha.get(fix.sha) ?? []
        return paths.includes(comment.path)
      })
      if (earlierOverlap) {
        return 'fixups-first'
      }
    }
  }

  return 'comments-first'
}

export function commitHasMessageEdit(
  messageEdits: Record<string, MessageEdit>,
  sha: string,
): boolean {
  const edit = messageEdits[sha]
  if (!edit) return false
  return edit.subject !== undefined || edit.body !== undefined
}

export function formatCommitMessage(commit: CommitSummary, edit: MessageEdit): string {
  const subject = edit.subject ?? commit.subject
  const body = edit.body !== undefined ? edit.body : commit.body
  if (body.trim() === '') {
    return subject
  }
  return `${subject}\n\n${body}`
}

export function buildFixupRebaseTodo(
  commits: CommitSummary[],
  /**
   * Branch commits to omit from pick/reword. Always the original `fix(review):`
   * commits, including ones that were split into partial objects for rebase.
   */
  skipPickShas: Set<string>,
  /** Fixup commit sha → branch commit it folds into (may be split parts). */
  fixTargetBySha: Map<string, string>,
  messageEdits: Record<string, MessageEdit> = {},
  /** Subjects for fix commits that are not in `commits` (split parts). */
  fixSubjectsBySha: Map<string, string> = new Map(),
): { lines: string[]; rewordMessages: string[] } {
  const fixupsByTarget = new Map<string, string[]>()
  for (const [fixSha, targetSha] of fixTargetBySha) {
    const list = fixupsByTarget.get(targetSha) ?? []
    list.push(fixSha)
    fixupsByTarget.set(targetSha, list)
  }

  const fixBySha = new Map(commits.map((c) => [c.sha, c]))

  const lines: string[] = []
  const rewordMessages: string[] = []
  for (const commit of commits) {
    if (skipPickShas.has(commit.sha)) {
      continue
    }
    const edit = messageEdits[commit.sha]
    const verb = edit && commitHasMessageEdit(messageEdits, commit.sha) ? 'reword' : 'pick'
    lines.push(`${verb} ${commit.sha} ${escapeRebaseSubject(commit.subject)}`)
    if (verb === 'reword' && edit) {
      rewordMessages.push(JSON.stringify(formatCommitMessage(commit, edit)))
    }
    const fixupShas = fixupsByTarget.get(commit.sha) ?? []
    for (const fixSha of fixupShas) {
      const subject =
        fixBySha.get(fixSha)?.subject ?? fixSubjectsBySha.get(fixSha) ?? 'fix(review):'
      lines.push(`fixup ${fixSha} ${escapeRebaseSubject(subject)}`)
    }
  }

  return { lines, rewordMessages }
}

async function gitStdout(
  cwd: string,
  args: string[],
  env?: NodeJS.ProcessEnv,
): Promise<string> {
  const { stdout } = await execFileAsync('git', args, {
    cwd,
    env,
    maxBuffer: 16 * 1024 * 1024,
  })
  return stdout
}

/** Paths changed between a commit and its parent (name-only, no renames detected). */
export async function listPathsChangedInCommit(cwd: string, sha: string): Promise<string[]> {
  const stdout = await gitStdout(cwd, [
    'diff-tree',
    '--no-commit-id',
    '--name-only',
    '-r',
    sha,
  ])
  return stdout.split('\n').map((line) => line.trim()).filter(Boolean)
}

async function pathExistsInCommit(cwd: string, sha: string, filePath: string): Promise<boolean> {
  try {
    await gitStdout(cwd, ['cat-file', '-e', `${sha}:${filePath}`])
    return true
  } catch {
    return false
  }
}

/**
 * True when the review-fix commit's own hunk for `filePath` (`fix^..fix`)
 * applies cleanly onto `targetSha`.
 *
 * Uses the fix's patch, not `diff(target, fix)`. A tip-to-target diff always
 * applies onto the target by construction and cannot tell which commit owns
 * the change.
 */
export async function pathPatchAppliesToCommit(
  cwd: string,
  targetSha: string,
  fixSha: string,
  filePath: string,
): Promise<boolean> {
  const patch = await gitStdout(cwd, ['diff', `${fixSha}^`, fixSha, '--', filePath])
  if (patch.trim() === '') {
    return true
  }
  const id = randomUUID()
  const patchFile = path.join(os.tmpdir(), `branch-review-patch-${id}.diff`)
  const indexFile = path.join(os.tmpdir(), `branch-review-apply-${id}.index`)
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_INDEX_FILE: indexFile }
  try {
    await writeFile(patchFile, patch, 'utf8')
    // Check against the target commit's tree, not the worktree tip.
    await gitStdout(cwd, ['read-tree', targetSha], env)
    await gitStdout(cwd, ['apply', '--cached', '--check', '--whitespace=nowarn', patchFile], env)
    return true
  } catch {
    return false
  } finally {
    await unlink(patchFile).catch(() => {})
    await unlink(indexFile).catch(() => {})
  }
}

/**
 * Latest candidate that changed `filePath`, or undefined when none did.
 * Folding earlier than this makes later picks replay stale hunks on top of the
 * already-fixed file and conflict.
 */
export async function latestCandidateTouchingPath(
  cwd: string,
  filePath: string,
  candidateShas: string[],
): Promise<string | undefined> {
  let latest: string | undefined
  for (const candidate of candidateShas) {
    const touchedHere = (await listPathsChangedInCommit(cwd, candidate)).includes(filePath)
    if (touchedHere) {
      latest = candidate
    }
  }
  return latest
}

/**
 * Picks the earliest branch commit (at or after the last path touch) that can
 * accept this file's patch from the review-fix commit.
 *
 * Auto-apply often updates call sites in later commits while the comment sits
 * on an earlier one. Folding the whole tip fix onto the early commit then
 * conflicts. Splitting by path avoids that.
 *
 * Never fold before a later feature commit that also touches the path. That
 * early fold looks clean against the original target tree, then breaks when
 * rebase replays the later feature commits.
 */
export async function resolvePathFoldTarget(
  cwd: string,
  filePath: string,
  fixSha: string,
  primaryTargetSha: string,
  candidateShas: string[],
): Promise<string> {
  const existedBeforeFix = await pathExistsInCommit(cwd, `${fixSha}^`, filePath)
  const existsInFix = await pathExistsInCommit(cwd, fixSha, filePath)
  const lastTouchSha = await latestCandidateTouchingPath(cwd, filePath, candidateShas)
  const lastTouchIndex = lastTouchSha ? candidateShas.indexOf(lastTouchSha) : 0

  for (let index = lastTouchIndex; index < candidateShas.length; index++) {
    const candidate = candidateShas[index]!
    const existsInCandidate = await pathExistsInCommit(cwd, candidate, filePath)
    const touchedHere = (await listPathsChangedInCommit(cwd, candidate)).includes(filePath)

    if (!existsInCandidate && !existsInFix) {
      continue
    }

    if (!existsInCandidate) {
      if (existedBeforeFix) {
        // File was already on the branch (added in a later commit). Do not
        // treat the fix as a pure add onto an early commit. Only the commit
        // that introduces the file may receive it.
        if (!touchedHere) {
          continue
        }
      } else if (candidate !== primaryTargetSha) {
        // Brand-new file from the fix: keep it with the comment target.
        continue
      } else {
        return primaryTargetSha
      }
    }

    if (await pathPatchAppliesToCommit(cwd, candidate, fixSha, filePath)) {
      return candidate
    }
  }

  // Stacked tip fixes often need earlier fixups before their own patch matches.
  // Prefer the last touching commit so later feature picks are not replayed
  // onto an already-fixed tree. Blob-replace commits parented on that target
  // finish the fold when the raw patch still does not apply.
  if (lastTouchSha) {
    return lastTouchSha
  }

  if (candidateShas.includes(primaryTargetSha)) {
    return primaryTargetSha
  }

  throw new Error(
    `Could not fold ${filePath} from review fix ${fixSha.slice(0, 7)} into any commit ` +
      `from ${primaryTargetSha.slice(0, 7)} onward. Resolve the conflict by hand, then retry.`,
  )
}

/** Groups paths in a review-fix commit by the branch commit they should fold into. */
export async function partitionFixPathsByTarget(
  cwd: string,
  commits: CommitSummary[],
  fixCommitShas: Set<string>,
  fixSha: string,
  primaryTargetSha: string,
): Promise<Map<string, string[]>> {
  const index = indexBySha(commits)
  const fixIndex = index.get(fixSha)
  const primaryIndex = index.get(primaryTargetSha)
  if (fixIndex === undefined || primaryIndex === undefined) {
    throw new Error(`Missing commit while partitioning review fix ${fixSha.slice(0, 7)}`)
  }

  const candidates: string[] = []
  for (const commit of commits) {
    if (fixCommitShas.has(commit.sha)) continue
    const commitIndex = index.get(commit.sha)
    if (commitIndex === undefined) continue
    if (commitIndex < primaryIndex || commitIndex >= fixIndex) continue
    candidates.push(commit.sha)
  }
  if (candidates[0] !== primaryTargetSha) {
    candidates.sort((left, right) => (index.get(left) ?? 0) - (index.get(right) ?? 0))
  }

  const paths = await listPathsChangedInCommit(cwd, fixSha)
  const groups = new Map<string, string[]>()
  for (const filePath of paths) {
    const target = await resolvePathFoldTarget(
      cwd,
      filePath,
      fixSha,
      primaryTargetSha,
      candidates,
    )
    const list = groups.get(target) ?? []
    list.push(filePath)
    groups.set(target, list)
  }
  return groups
}

/**
 * Builds a commit object whose tree is `fix^` plus only `paths` taken from `fixSha`.
 * The commit is not on any branch. Rebase fixup only needs the object.
 */
export async function createPartialFixCommit(
  cwd: string,
  fixSha: string,
  paths: string[],
  message: string,
): Promise<string> {
  const parent = (await gitStdout(cwd, ['rev-parse', `${fixSha}^`])).trim()
  return writePathOverlayCommit(cwd, parent, fixSha, paths, message)
}

/**
 * Builds a fixup commit parented on `targetSha` with `paths` taken from `fixSha`.
 *
 * Unlike `createPartialFixCommit`, the diff is against the fold target tree, so
 * `git rebase` fixup after `pick target` applies even when `fix^..fix` does not
 * match that early tree (stacked tip fixes, drifted call sites).
 */
export async function createBlobReplaceFixCommit(
  cwd: string,
  targetSha: string,
  fixSha: string,
  paths: string[],
  message: string,
): Promise<string> {
  return writePathOverlayCommit(cwd, targetSha, fixSha, paths, message)
}

async function writePathOverlayCommit(
  cwd: string,
  parentSha: string,
  blobSourceSha: string,
  paths: string[],
  message: string,
): Promise<string> {
  const indexFile = path.join(os.tmpdir(), `branch-review-fixup-${randomUUID()}.index`)
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_INDEX_FILE: indexFile }
  try {
    await gitStdout(cwd, ['read-tree', parentSha], env)
    for (const filePath of paths) {
      const ls = await gitStdout(cwd, ['ls-tree', '-z', blobSourceSha, '--', filePath])
      if (ls.length === 0) {
        await gitStdout(cwd, ['update-index', '--force-remove', '--', filePath], env)
        continue
      }
      // ls-tree -z: <mode> <type> <sha>\t<path>\0
      const entry = ls.replace(/\0$/, '')
      const tab = entry.indexOf('\t')
      const meta = tab >= 0 ? entry.slice(0, tab) : entry
      const [mode, , blob] = meta.split(/\s+/)
      if (!mode || !blob) {
        throw new Error(`Could not read ${filePath} from ${blobSourceSha.slice(0, 7)}`)
      }
      await gitStdout(
        cwd,
        ['update-index', '--add', '--cacheinfo', `${mode},${blob},${filePath}`],
        env,
      )
    }
    const tree = (await gitStdout(cwd, ['write-tree'], env)).trim()
    return (
      await gitStdout(cwd, ['commit-tree', tree, '-p', parentSha, '-m', message])
    ).trim()
  } finally {
    await unlink(indexFile).catch(() => {})
  }
}

export type SplitFixupsForFoldResult = {
  /** Fix commit shas to feed the rebase todo (may include split parts). */
  rebaseFixShas: Set<string>
  /** Target commit for each rebase fix sha. */
  rebaseFixTargets: Map<string, string>
  /** Subjects for split parts that are not listed in branch commits. */
  rebaseFixSubjects: Map<string, string>
}

type PathFoldPlan = {
  targetSha: string
  blobSourceSha: string
  subject: string
}

/** Consecutive `fix(review):` runs. Mid-stack runs stay separate from tip stacks. */
export function groupConsecutiveFixRuns(
  commits: CommitSummary[],
  fixTargetBySha: Map<string, string>,
): CommitSummary[][] {
  const runs: CommitSummary[][] = []
  let current: CommitSummary[] = []
  for (const commit of commits) {
    if (fixTargetBySha.has(commit.sha)) {
      current.push(commit)
      continue
    }
    if (current.length > 0) {
      runs.push(current)
      current = []
    }
  }
  if (current.length > 0) {
    runs.push(current)
  }
  return runs
}

async function emitBlobReplaceFixupsForPathPlan(
  cwd: string,
  commits: CommitSummary[],
  pathPlan: Map<string, PathFoldPlan>,
  rebaseFixShas: Set<string>,
  rebaseFixTargets: Map<string, string>,
  rebaseFixSubjects: Map<string, string>,
): Promise<void> {
  if (pathPlan.size === 0) {
    return
  }

  const index = indexBySha(commits)
  const pathsByTarget = new Map<string, string[]>()
  const subjectByTarget = new Map<string, string>()
  const blobSourceByPath = new Map<string, string>()
  for (const [filePath, plan] of pathPlan) {
    const list = pathsByTarget.get(plan.targetSha) ?? []
    list.push(filePath)
    pathsByTarget.set(plan.targetSha, list)
    subjectByTarget.set(plan.targetSha, plan.subject)
    blobSourceByPath.set(filePath, plan.blobSourceSha)
  }

  const orderedTargets = [...pathsByTarget.keys()].sort(
    (left, right) => (index.get(left) ?? 0) - (index.get(right) ?? 0),
  )

  for (const targetSha of orderedTargets) {
    const paths = pathsByTarget.get(targetSha) ?? []
    const subject = subjectByTarget.get(targetSha) ?? 'fix(review):'
    const indexFile = path.join(os.tmpdir(), `branch-review-fixup-${randomUUID()}.index`)
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_INDEX_FILE: indexFile }
    let partSha: string
    try {
      await gitStdout(cwd, ['read-tree', targetSha], env)
      for (const filePath of paths) {
        const blobSourceSha = blobSourceByPath.get(filePath)
        if (!blobSourceSha) {
          continue
        }
        const ls = await gitStdout(cwd, ['ls-tree', '-z', blobSourceSha, '--', filePath])
        if (ls.length === 0) {
          await gitStdout(cwd, ['update-index', '--force-remove', '--', filePath], env)
          continue
        }
        const entry = ls.replace(/\0$/, '')
        const tab = entry.indexOf('\t')
        const meta = tab >= 0 ? entry.slice(0, tab) : entry
        const [mode, , blob] = meta.split(/\s+/)
        if (!mode || !blob) {
          throw new Error(`Could not read ${filePath} from ${blobSourceSha.slice(0, 7)}`)
        }
        await gitStdout(
          cwd,
          ['update-index', '--add', '--cacheinfo', `${mode},${blob},${filePath}`],
          env,
        )
      }
      const tree = (await gitStdout(cwd, ['write-tree'], env)).trim()
      partSha = (
        await gitStdout(cwd, ['commit-tree', tree, '-p', targetSha, '-m', subject])
      ).trim()
    } finally {
      await unlink(indexFile).catch(() => {})
    }

    rebaseFixShas.add(partSha)
    rebaseFixTargets.set(partSha, targetSha)
    rebaseFixSubjects.set(partSha, subject)
  }
}

/**
 * When a review-fix commit touches files that only apply onto later branch
 * commits, replace it with one partial commit per fold target.
 *
 * Consecutive tip fixes that walk back to the same feature commit are
 * coalesced: each path keeps the latest blob and the latest fold target, then
 * one blob-replace fixup per target is emitted. Mid-stack fix runs (with
 * feature commits after them) stay in their own coalesced group so later
 * feature picks still see those edits in their parents.
 */
export async function splitFixupsForFold(
  cwd: string,
  commits: CommitSummary[],
  fixCommitShas: Set<string>,
  fixTargetBySha: Map<string, string>,
): Promise<SplitFixupsForFoldResult> {
  const index = indexBySha(commits)
  const rebaseFixShas = new Set<string>()
  const rebaseFixTargets = new Map<string, string>()
  const rebaseFixSubjects = new Map<string, string>()
  const runs = groupConsecutiveFixRuns(commits, fixTargetBySha)

  for (const run of runs) {
    const pathPlan = new Map<string, PathFoldPlan>()

    for (const commit of run) {
      const primaryTarget = fixTargetBySha.get(commit.sha)!
      const groups = await partitionFixPathsByTarget(
        cwd,
        commits,
        fixCommitShas,
        commit.sha,
        primaryTarget,
      )

      if (groups.size === 0) {
        rebaseFixShas.add(commit.sha)
        rebaseFixTargets.set(commit.sha, primaryTarget)
        continue
      }

      for (const [targetSha, paths] of groups) {
        for (const filePath of paths) {
          const previous = pathPlan.get(filePath)
          const previousIndex = previous ? (index.get(previous.targetSha) ?? -1) : -1
          const nextIndex = index.get(targetSha) ?? -1
          const targetForPath = nextIndex >= previousIndex ? targetSha : previous!.targetSha
          pathPlan.set(filePath, {
            targetSha: targetForPath,
            blobSourceSha: commit.sha,
            subject: commit.subject,
          })
        }
      }
    }

    if (pathPlan.size === 0) {
      continue
    }

    await emitBlobReplaceFixupsForPathPlan(
      cwd,
      commits,
      pathPlan,
      rebaseFixShas,
      rebaseFixTargets,
      rebaseFixSubjects,
    )
  }

  if (rebaseFixShas.size === 0) {
    for (const [fixSha, primaryTarget] of fixTargetBySha) {
      rebaseFixShas.add(fixSha)
      rebaseFixTargets.set(fixSha, primaryTarget)
    }
  }

  return { rebaseFixShas, rebaseFixTargets, rebaseFixSubjects }
}

/** Maps pre-rebase branch commit shas to post-rebase shas (fix commits omitted, order preserved). */
export function buildShaRemapAfterFold(
  commitsBefore: CommitSummary[],
  fixCommitShas: Set<string>,
  commitsAfter: CommitSummary[],
): Map<string, string> {
  const oldShas: string[] = []
  for (const commit of commitsBefore) {
    if (!fixCommitShas.has(commit.sha)) {
      oldShas.push(commit.sha)
    }
  }
  const afterShas = commitsAfter
    .filter((commit) => !isFoldableFixCommit(commit))
    .map((c) => c.sha)
  if (oldShas.length !== afterShas.length) {
    throw new Error(
      `Expected ${oldShas.length} commits after folding, found ${afterShas.length}.`,
    )
  }
  const remap = new Map<string, string>()
  for (let index = 0; index < oldShas.length; index++) {
    remap.set(oldShas[index]!, afterShas[index]!)
  }
  return remap
}

export function remapCommentsFileAfterFold(
  file: CommentsFile,
  remap: Map<string, string>,
  foldedFixShas: Set<string>,
): void {
  for (const comment of file.comments) {
    const nextSha = remap.get(comment.commitSha)
    if (nextSha) {
      comment.commitSha = nextSha
    }
    if (comment.applyCommitSha && foldedFixShas.has(comment.applyCommitSha)) {
      delete comment.applyCommitSha
      delete comment.applyError
    }
  }

  const previousReviewed = file.reviewedShas ?? []
  const seenReviewed = new Set<string>()
  file.reviewedShas = []
  for (const sha of previousReviewed) {
    if (foldedFixShas.has(sha)) {
      continue
    }
    const next = remap.get(sha) ?? sha
    if (foldedFixShas.has(next)) {
      continue
    }
    if (seenReviewed.has(next)) {
      continue
    }
    seenReviewed.add(next)
    file.reviewedShas.push(next)
  }

  const messageEdits = file.messageEdits ?? {}
  const nextEdits: typeof messageEdits = {}
  for (const [sha, edit] of Object.entries(messageEdits)) {
    nextEdits[remap.get(sha) ?? sha] = edit
  }
  file.messageEdits = nextEdits
}

function rewrittenCommitShasAfterRemap(
  commitsBefore: CommitSummary[],
  fixCommitShas: Set<string>,
  remap: Map<string, string>,
): Set<string> {
  const shas = new Set<string>()
  for (const commit of commitsBefore) {
    if (fixCommitShas.has(commit.sha)) {
      continue
    }
    shas.add(remap.get(commit.sha) ?? commit.sha)
  }
  return shas
}

/**
 * Drops resolved line/file comments on commits that were rewritten by apply review fixes.
 * Their anchors and snippets often no longer match the diff after fold or reword.
 */
export function pruneResolvedCommentsAfterHistoryRewrite(
  file: CommentsFile,
  rewrittenCommitShas: Set<string>,
): void {
  if (rewrittenCommitShas.size === 0) {
    return
  }
  file.comments = file.comments.filter((comment) => {
    if (comment.resolved !== true) {
      return true
    }
    if (comment.kind === 'commit') {
      return true
    }
    return !rewrittenCommitShas.has(comment.commitSha)
  })
}

/** Clears message edits that were written into git during apply. */
export function clearMessageEdits(file: CommentsFile, appliedShas: Iterable<string>): void {
  const edits = { ...(file.messageEdits ?? {}) }
  for (const sha of appliedShas) {
    delete edits[sha]
  }
  file.messageEdits = edits
}

async function runInteractiveRebase(
  repoRoot: string,
  cwd: string,
  baseSha: string,
  todoLines: string[],
  rewordMessages: string[] = [],
): Promise<void> {
  const todoBody = `${todoLines.join('\n')}\n`
  const todoPath = path.join(repoRoot, '.branch-review', 'rebase-todo.txt')
  await writeFile(todoPath, todoBody, 'utf8')

  const sequenceEditor = `sh -c 'cp "${todoPath}" "$1"' sh`

  const env: NodeJS.ProcessEnv = {
    ...process.env,
    GIT_SEQUENCE_EDITOR: sequenceEditor,
  }

  if (rewordMessages.length > 0) {
    const queuePath = path.join(repoRoot, '.branch-review', 'reword-queue.txt')
    await writeFile(queuePath, `${rewordMessages.join('\n')}\n`, 'utf8')
    const helper = fileURLToPath(new URL('./reword-from-queue.mjs', import.meta.url))
    env.GIT_EDITOR = `node "${helper}" "$1" "${queuePath}"`
  }

  try {
    await execFileAsync('git', ['rebase', '-i', baseSha], {
      cwd,
      env,
      maxBuffer: 16 * 1024 * 1024,
    })
  } catch (error) {
    await execFileAsync('git', ['rebase', '--abort'], { cwd }).catch(() => {})
    const detail = error instanceof Error ? error.message : String(error)
    throw new RebaseConflictError(
      `Nothing was applied. Rebase conflicted while folding fixup commits.\n${detail}`,
    )
  }
}

export type ApplyReviewFixesResult = {
  /** Fix-up (`fixup!` and `fix(review):`) commits folded into their target commits. */
  folded: number
  messagesApplied: number
  /** Open comments the agent applied (code change or history rewrite). */
  commentsApplied: number
  /** Open comments the agent answered without a change. */
  commentsAnswered: number
  /** True when the agent rewrote history (split, combine, reorder). */
  historyRewritten: boolean
  /** Ref that keeps the branch tip from before the rewrite, or null. */
  backupRef: string | null
  /** Message edits dropped because the agent rewrote their commit. */
  messageEditsDropped: number
  headSha: string
}

export type CleanupCommitsResult = ApplyReviewFixesResult

export type ApplyReviewFixesOptions = {
  /** Environment for the agent process. Tests pass a fake agent command here. */
  env?: NodeJS.ProcessEnv
}

type FoldPassResult = {
  commitsBefore: CommitSummary[]
  commitsAfter: CommitSummary[]
  fixCommitShas: Set<string>
  remap: Map<string, string>
  affectedTargetsAfterRemap: Set<string>
  rewordedShasAfterRemap: string[]
  foldedCount: number
  messagesApplied: number
}

/**
 * The only operation that may rewrite history. It runs in a scratch worktree and
 * publishes the review branch only when every step succeeds with no conflicts:
 * - Decides whether fix-up commits fold before or after open comments.
 * - Auto-squashes `fixup!` commits and folds `fix(review):` commits.
 * - Applies open comments in one agent run and writes edited commit messages.
 */
export async function applyReviewFixes(
  repoPath: string,
  options: ApplyReviewFixesOptions = {},
): Promise<ApplyReviewFixesResult> {
  const result = await withRepoApplyLock(repoPath, () =>
    applyReviewFixesLocked(repoPath, options),
  )
  return result
}

async function applyReviewFixesLocked(
  repoPath: string,
  options: ApplyReviewFixesOptions,
): Promise<ApplyReviewFixesResult> {
  const config = await readConfig(repoPath)
  if (!isConfigReady(config)) {
    throw Object.assign(new Error('Select a review branch and base branch first.'), { status: 400 })
  }

  const reviewBranch = config.reviewBranch!
  const baseBranch = config.baseBranch
  const root = await getRepoRoot(repoPath)

  const [commitsInitial, commentsFileInitial, oldTip, baseSha] = await Promise.all([
    listCommitsNotInBase(root, baseBranch, reviewBranch),
    readComments(repoPath, reviewBranch, baseBranch),
    resolveCommitish(root, reviewBranch),
    resolveForkPoint(root, baseBranch, reviewBranch),
  ])

  const openComments = openCommentsToApply(commentsFileInitial.comments)
  const fixCommitsInitial = commitsInitial.filter(isFoldableFixCommit)
  const initialMessageEdits = commentsFileInitial.messageEdits ?? {}
  const initialEditShas = messageEditShasOnBranch(commitsInitial, initialMessageEdits)

  if (
    openComments.length === 0 &&
    fixCommitsInitial.length === 0 &&
    initialEditShas.length === 0
  ) {
    throw Object.assign(
      new Error(
        'Nothing to apply. There are no open comments, no fixup commits, and no commit message edits.',
      ),
      { status: 400 },
    )
  }

  const worktree = await ensurePlanWorktree(root, reviewBranch)

  let preFold: FoldPassResult | null = null
  let planRun: WorktreePlanRun | null = null
  let postFold: FoldPassResult | null = null

  if (openComments.length === 0) {
    postFold = await runFoldAndRewordInWorktree({
      root,
      worktree,
      baseBranch,
      baseSha,
      commits: commitsInitial,
      fixCommits: fixCommitsInitial,
      comments: commentsFileInitial.comments,
      messageEdits: initialMessageEdits,
    })
  } else {
    let order: ApplyOrder = 'comments-first'
    if (fixCommitsInitial.length > 0) {
      const fixTargetBySha = resolveReviewFixTargets(
        commitsInitial,
        fixCommitsInitial,
        commentsFileInitial.comments,
      )
      const fixPathsBySha = await collectFixPathsBySha(worktree, fixCommitsInitial)
      order = decideApplyOrder({
        commits: commitsInitial,
        fixCommits: fixCommitsInitial,
        fixTargetBySha,
        fixPathsBySha,
        openComments,
      })
    }

    const workingFile = structuredClone(commentsFileInitial)
    let commitsForAgent = commitsInitial

    if (order === 'fixups-first' && fixCommitsInitial.length > 0) {
      preFold = await runFoldAndRewordInWorktree({
        root,
        worktree,
        baseBranch,
        baseSha,
        commits: commitsInitial,
        fixCommits: fixCommitsInitial,
        comments: workingFile.comments,
        messageEdits: {},
      })
      applyFoldPassToCommentsFile(workingFile, preFold)
      await reanchorCommentsInFile(worktree, preFold.affectedTargetsAfterRemap, workingFile)
      commitsForAgent = preFold.commitsAfter
    }

    const openForAgent = openCommentsToApply(workingFile.comments)
    planRun = await runPlanInWorktree({
      repoPath,
      worktree,
      reviewBranch,
      baseBranch,
      baseSha,
      commitsBefore: commitsForAgent,
      openComments: openForAgent,
      messageEdits: workingFile.messageEdits ?? {},
      autoApplyDriver: config.autoApplyDriver,
      autoApplyModel: config.autoApplyModel,
      env: options.env,
    })
    applyPlanReportToCommentsFile(workingFile, planRun)

    const commitsAfterAgent = planRun.commitsAfter
    const remainingFixCommits = commitsAfterAgent.filter(isFoldableFixCommit)
    const remainingEdits = workingFile.messageEdits ?? {}
    const remainingEditShas = messageEditShasOnBranch(commitsAfterAgent, remainingEdits)

    if (remainingFixCommits.length > 0 || remainingEditShas.length > 0) {
      postFold = await runFoldAndRewordInWorktree({
        root,
        worktree,
        baseBranch,
        baseSha,
        commits: commitsAfterAgent,
        fixCommits: remainingFixCommits,
        comments: workingFile.comments,
        messageEdits: remainingEdits,
      })
    }
  }

  const finalTip = (await gitStdout(worktree, ['rev-parse', 'HEAD'])).trim()
  let backupRef: string | null = null
  if (finalTip !== oldTip) {
    backupRef = await publishRewrittenBranch(root, reviewBranch, oldTip, finalTip)
  }

  let droppedMessageEdits = 0
  await mutateComments(repoPath, reviewBranch, baseBranch, (file) => {
    if (preFold) {
      applyFoldPassToCommentsFile(file, preFold)
    }
    if (planRun) {
      const planApplied = applyPlanReportToCommentsFile(file, planRun)
      droppedMessageEdits = planApplied.droppedMessageEdits
    }
    if (postFold) {
      applyFoldPassToCommentsFile(file, postFold)
    }
  })

  const changedCommitShas = collectChangedCommitShas(preFold, planRun, postFold)
  if (changedCommitShas.size > 0) {
    const current = await readComments(repoPath, reviewBranch, baseBranch)
    const patches = await reanchorLineCommentsOnCommits(root, changedCommitShas, current.comments)
    if (patches.size > 0) {
      await mutateComments(repoPath, reviewBranch, baseBranch, (file) => {
        file.comments = file.comments.map((comment) => patches.get(comment.id) ?? comment)
      })
    }
  }

  await stampReviewTips(repoPath, config)

  const folded = (preFold?.foldedCount ?? 0) + (postFold?.foldedCount ?? 0)
  const messagesApplied = (preFold?.messagesApplied ?? 0) + (postFold?.messagesApplied ?? 0)
  const result: ApplyReviewFixesResult = {
    folded,
    messagesApplied,
    commentsApplied: planRun?.applied ?? 0,
    commentsAnswered: planRun?.answered ?? 0,
    historyRewritten: planRun?.rewrote ?? false,
    backupRef,
    messageEditsDropped: droppedMessageEdits,
    headSha: finalTip,
  }
  return result
}

function messageEditShasOnBranch(
  commits: CommitSummary[],
  messageEdits: Record<string, MessageEdit>,
): string[] {
  const branchShas = new Set(commits.map((commit) => commit.sha))
  const shas = Object.keys(messageEdits).filter(
    (sha) => branchShas.has(sha) && commitHasMessageEdit(messageEdits, sha),
  )
  return shas
}

async function collectFixPathsBySha(
  cwd: string,
  fixCommits: CommitSummary[],
): Promise<Map<string, string[]>> {
  const map = new Map<string, string[]>()
  for (const fix of fixCommits) {
    const paths = await listPathsChangedInCommit(cwd, fix.sha)
    map.set(fix.sha, paths)
  }
  return map
}

async function runFoldAndRewordInWorktree(input: {
  root: string
  worktree: string
  baseBranch: string
  baseSha: string
  commits: CommitSummary[]
  fixCommits: CommitSummary[]
  comments: Comment[]
  messageEdits: Record<string, MessageEdit>
}): Promise<FoldPassResult> {
  const fixCommitShas = new Set(input.fixCommits.map((commit) => commit.sha))
  const fixTargetBySha =
    input.fixCommits.length > 0
      ? resolveReviewFixTargets(input.commits, input.fixCommits, input.comments)
      : new Map<string, string>()

  const { combinedTargets, fixSubjects } = await buildCombinedFoldTargets(
    input.worktree,
    input.commits,
    input.fixCommits,
    fixCommitShas,
    fixTargetBySha,
  )

  const { lines: todoLines, rewordMessages } = buildFixupRebaseTodo(
    input.commits,
    fixCommitShas,
    combinedTargets,
    input.messageEdits,
    fixSubjects,
  )

  await runInteractiveRebase(input.root, input.worktree, input.baseSha, todoLines, rewordMessages)

  const commitsAfter = await listCommitsNotInBase(input.worktree, input.baseBranch, 'HEAD')
  const remap = buildShaRemapAfterFold(input.commits, fixCommitShas, commitsAfter)

  const affectedTargetsAfterRemap = new Set<string>()
  for (const targetSha of combinedTargets.values()) {
    affectedTargetsAfterRemap.add(remap.get(targetSha) ?? targetSha)
  }

  const rewordedShasAfterRemap = input.commits
    .filter(
      (commit) =>
        !fixCommitShas.has(commit.sha) && commitHasMessageEdit(input.messageEdits, commit.sha),
    )
    .map((commit) => remap.get(commit.sha) ?? commit.sha)

  const result: FoldPassResult = {
    commitsBefore: input.commits,
    commitsAfter,
    fixCommitShas,
    remap,
    affectedTargetsAfterRemap,
    rewordedShasAfterRemap,
    foldedCount: input.fixCommits.length,
    messagesApplied: rewordMessages.length,
  }
  return result
}

async function buildCombinedFoldTargets(
  cwd: string,
  commits: CommitSummary[],
  fixCommits: CommitSummary[],
  fixCommitShas: Set<string>,
  fixTargetBySha: Map<string, string>,
): Promise<{
  combinedTargets: Map<string, string>
  fixSubjects: Map<string, string>
}> {
  const reviewFixTargets = new Map<string, string>()
  const gitFixupTargets = new Map<string, string>()

  for (const fix of fixCommits) {
    const targetSha = fixTargetBySha.get(fix.sha)
    if (!targetSha) continue
    if (isReviewFixCommit(fix)) {
      reviewFixTargets.set(fix.sha, targetSha)
    } else {
      gitFixupTargets.set(fix.sha, targetSha)
    }
  }

  const split =
    reviewFixTargets.size > 0
      ? await splitFixupsForFold(cwd, commits, fixCommitShas, reviewFixTargets)
      : {
          rebaseFixShas: new Set<string>(),
          rebaseFixTargets: new Map<string, string>(),
          rebaseFixSubjects: new Map<string, string>(),
        }

  const combinedTargets = new Map<string, string>()
  for (const [fixSha, targetSha] of split.rebaseFixTargets) {
    combinedTargets.set(fixSha, targetSha)
  }
  for (const [fixSha, targetSha] of gitFixupTargets) {
    combinedTargets.set(fixSha, targetSha)
  }

  const result = { combinedTargets, fixSubjects: split.rebaseFixSubjects }
  return result
}

function applyFoldPassToCommentsFile(file: CommentsFile, pass: FoldPassResult): void {
  const rewritten = rewrittenCommitShasAfterRemap(
    pass.commitsBefore,
    pass.fixCommitShas,
    pass.remap,
  )
  remapCommentsFileAfterFold(file, pass.remap, pass.fixCommitShas)
  pruneResolvedCommentsAfterHistoryRewrite(file, rewritten)
  if (pass.rewordedShasAfterRemap.length > 0) {
    clearMessageEdits(file, pass.rewordedShasAfterRemap)
  }
}

async function reanchorCommentsInFile(
  cwd: string,
  affectedShas: Set<string>,
  file: CommentsFile,
): Promise<void> {
  if (affectedShas.size === 0) {
    return
  }
  const patches = await reanchorLineCommentsOnCommits(cwd, affectedShas, file.comments)
  if (patches.size > 0) {
    file.comments = file.comments.map((comment) => patches.get(comment.id) ?? comment)
  }
}

function collectChangedCommitShas(
  preFold: FoldPassResult | null,
  planRun: WorktreePlanRun | null,
  postFold: FoldPassResult | null,
): Set<string> {
  const shas = new Set<string>()
  if (planRun?.mapping) {
    for (const [oldSha, nextSha] of planRun.mapping.map) {
      if (oldSha !== nextSha) {
        const finalSha = postFold?.remap.get(nextSha) ?? nextSha
        shas.add(finalSha)
      }
    }
  }
  if (preFold) {
    for (const targetSha of preFold.affectedTargetsAfterRemap) {
      const afterAgent = planRun?.mapping?.map.get(targetSha) ?? targetSha
      const finalSha = postFold?.remap.get(afterAgent) ?? afterAgent
      shas.add(finalSha)
    }
  }
  if (postFold) {
    for (const targetSha of postFold.affectedTargetsAfterRemap) {
      shas.add(targetSha)
    }
  }
  return shas
}

/**
 * Stamps post-rewrite tip SHAs so the next /api/commits read does not rely on
 * sanitize alone (and so a brief sanitize race cannot clear a ready config).
 */
async function stampReviewTips(repoPath: string, config: ReviewConfig): Promise<void> {
  await writeConfig(repoPath, {
    baseBranch: config.baseBranch,
    reviewBranch: config.reviewBranch,
    autoApply: config.autoApply,
    autoApplyDriver: config.autoApplyDriver,
    autoApplyModel: config.autoApplyModel,
    autoApplyDelaySeconds: config.autoApplyDelaySeconds,
  })
}

/** @deprecated Use applyReviewFixes */
export const cleanupReviewFixCommits = applyReviewFixes