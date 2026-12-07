import { execFile } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { unlink, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { getRepoRoot } from '../git.js'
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
import { planOpenComments } from './planner.js'
import { reanchorLineCommentsOnCommits } from './reanchor-line-comments.js'
import {
  isReviewPublishGitCwd,
  publishDetachedBranchRef,
  resolveReviewBranchGitCwd,
  syncWorktreeToBranch,
} from './worktree.js'

const execFileAsync = promisify(execFile)

const REVIEW_FIX_SUBJECT = /^fix\(review\):/i
const COMMENT_ID_TRAILER = /Applies review comment ([0-9A-Z]+)/

export function isReviewFixCommit(commit: CommitSummary): boolean {
  if (REVIEW_FIX_SUBJECT.test(commit.subject)) {
    return true
  }
  return COMMENT_ID_TRAILER.test(commit.body)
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

/**
 * Maps each review-fix commit sha to the non-fix branch commit it should
 * fold into. When a comment sits on another `fix(review):` commit, walks to
 * that fix's target so fold never aims at a commit that will be dropped.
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
    let targetSha = commentTargetSha(fix, byId, byApplySha, branchShas)

    if (!targetSha) {
      throw new Error(
        `Could not find a branch commit to fold review fix ${fix.shortSha} into. ` +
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
      const nestedTarget = commentTargetSha(nestedFix, byId, byApplySha, branchShas)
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
 * Picks the earliest branch commit (preferring the comment target) that can
 * accept this file's patch from the review-fix commit.
 *
 * Auto-apply often updates call sites in later commits while the comment sits
 * on an earlier one. Folding the whole tip fix onto the early commit then
 * conflicts. Splitting by path avoids that.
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

  for (const candidate of candidateShas) {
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

    // Stacked fixes on the same feature commit often need earlier fixups on
    // that commit before their patch matches the original tree. If this
    // feature commit owns the path, still fold here and rely on fixup order.
    if (candidate === primaryTargetSha && touchedHere) {
      return candidate
    }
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
  const indexFile = path.join(os.tmpdir(), `branch-review-fixup-${randomUUID()}.index`)
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_INDEX_FILE: indexFile }
  try {
    await gitStdout(cwd, ['read-tree', parent], env)
    for (const filePath of paths) {
      const ls = await gitStdout(cwd, ['ls-tree', '-z', fixSha, '--', filePath])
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
        throw new Error(`Could not read ${filePath} from ${fixSha.slice(0, 7)}`)
      }
      await gitStdout(
        cwd,
        ['update-index', '--add', '--cacheinfo', `${mode},${blob},${filePath}`],
        env,
      )
    }
    const tree = (await gitStdout(cwd, ['write-tree'], env)).trim()
    return (
      await gitStdout(cwd, ['commit-tree', tree, '-p', parent, '-m', message])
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

/**
 * When a review-fix commit touches files that only apply onto later branch
 * commits, replace it with one partial commit per fold target.
 */
export async function splitFixupsForFold(
  cwd: string,
  commits: CommitSummary[],
  fixCommitShas: Set<string>,
  fixTargetBySha: Map<string, string>,
): Promise<SplitFixupsForFoldResult> {
  const rebaseFixShas = new Set<string>()
  const rebaseFixTargets = new Map<string, string>()
  const rebaseFixSubjects = new Map<string, string>()

  for (const [fixSha, primaryTarget] of fixTargetBySha) {
    const fix = commits.find((commit) => commit.sha === fixSha)
    if (!fix) {
      throw new Error(`Missing review fix commit ${fixSha.slice(0, 7)}`)
    }

    const groups = await partitionFixPathsByTarget(
      cwd,
      commits,
      fixCommitShas,
      fixSha,
      primaryTarget,
    )

    if (groups.size === 0) {
      rebaseFixShas.add(fixSha)
      rebaseFixTargets.set(fixSha, primaryTarget)
      continue
    }

    if (groups.size === 1) {
      const onlyTarget = groups.keys().next().value!
      rebaseFixShas.add(fixSha)
      rebaseFixTargets.set(fixSha, onlyTarget)
      continue
    }

    const message = fix.body.trim() === '' ? fix.subject : `${fix.subject}\n\n${fix.body}`
    const orderedTargets = [...groups.keys()].sort(
      (left, right) =>
        (indexBySha(commits).get(left) ?? 0) - (indexBySha(commits).get(right) ?? 0),
    )
    for (const target of orderedTargets) {
      const paths = groups.get(target) ?? []
      const partSha = await createPartialFixCommit(cwd, fixSha, paths, message)
      rebaseFixShas.add(partSha)
      rebaseFixTargets.set(partSha, target)
      rebaseFixSubjects.set(partSha, fix.subject)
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
  const afterShas = commitsAfter.filter((commit) => !isReviewFixCommit(commit)).map((c) => c.sha)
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
    throw new Error(`git rebase failed while applying review fixes.\n${detail}`)
  }
}

export type ApplyReviewFixesResult = {
  /** `fix(review):` commits folded into their target commits. */
  folded: number
  messagesApplied: number
  /** Open comments the agent applied (code change or history rewrite). */
  commentsApplied: number
  /** Open comments the agent answered without a change. */
  commentsAnswered: number
  /** True when the agent rewrote history (split, combine, reorder). */
  historyRewritten: boolean
  /** Ref that keeps the branch tip from before the agent rewrite, or null. */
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

/**
 * The only operation that may rewrite history. It does three things in order:
 * 1. One agent run applies all open comments on a scratch branch. The review
 *    branch moves only when no comment conflicts and the checks pass.
 * 2. Each `fix(review):` commit folds into its target commit.
 * 3. Saved commit message edits are written.
 */
export async function applyReviewFixes(
  repoPath: string,
  options: ApplyReviewFixesOptions = {},
): Promise<ApplyReviewFixesResult> {
  return withRepoApplyLock(repoPath, () => applyReviewFixesLocked(repoPath, options))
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

  const plan = await planOpenComments(repoPath, { env: options.env })
  const planFields = {
    commentsApplied: plan.applied,
    commentsAnswered: plan.answered,
    historyRewritten: plan.rewrote,
    backupRef: plan.backupRef,
    messageEditsDropped: plan.droppedMessageEdits,
  }

  const [commits, commentsFile] = await Promise.all([
    listCommitsNotInBase(root, baseBranch, reviewBranch),
    readComments(repoPath, reviewBranch, baseBranch),
  ])

  const messageEdits = commentsFile.messageEdits ?? {}
  const messageEditShas = Object.keys(messageEdits).filter((sha) =>
    commitHasMessageEdit(messageEdits, sha),
  )

  const fixCommits = commits.filter(isReviewFixCommit)
  if (fixCommits.length === 0 && messageEditShas.length === 0) {
    if (plan.handled === 0) {
      throw Object.assign(
        new Error(
          'Nothing to apply. There are no open comments, no "fix(review):" commits, and no commit message edits.',
        ),
        { status: 400 },
      )
    }
    await stampReviewTips(repoPath, config)
    const tip = await resolveCommitish(root, reviewBranch)
    return { folded: 0, messagesApplied: 0, ...planFields, headSha: tip }
  }

  const fixCommitShas = new Set(fixCommits.map((c) => c.sha))
  const fixTargetBySha =
    fixCommits.length > 0
      ? resolveReviewFixTargets(commits, fixCommits, commentsFile.comments)
      : new Map<string, string>()

  const gitCwd = await resolveReviewBranchGitCwd(root, reviewBranch)
  if (isReviewPublishGitCwd(root, gitCwd)) {
    await syncWorktreeToBranch(gitCwd, reviewBranch, root)
  }
  const baseSha = await resolveCommitish(gitCwd, baseBranch)

  // Auto-apply may change call sites in later commits while the comment sits on
  // an earlier one. Split those fix commits per path so fixup does not conflict.
  const split =
    fixTargetBySha.size > 0
      ? await splitFixupsForFold(gitCwd, commits, fixCommitShas, fixTargetBySha)
      : {
          rebaseFixShas: new Set<string>(),
          rebaseFixTargets: new Map<string, string>(),
          rebaseFixSubjects: new Map<string, string>(),
        }

  const { lines: todoLines, rewordMessages } = buildFixupRebaseTodo(
    commits,
    fixCommitShas,
    split.rebaseFixTargets.size > 0 ? split.rebaseFixTargets : fixTargetBySha,
    messageEdits,
    split.rebaseFixSubjects,
  )

  await runInteractiveRebase(root, gitCwd, baseSha, todoLines, rewordMessages)
  if (isReviewPublishGitCwd(root, gitCwd)) {
    await publishDetachedBranchRef(gitCwd, reviewBranch)
  }

  const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: gitCwd })
  const headSha = stdout.trim()

  const commitsAfter = await listCommitsNotInBase(root, baseBranch, reviewBranch)
  const remap = buildShaRemapAfterFold(commits, fixCommitShas, commitsAfter)

  const rewrittenCommitShas = rewrittenCommitShasAfterRemap(commits, fixCommitShas, remap)

  await mutateComments(repoPath, reviewBranch, baseBranch, (file) => {
    remapCommentsFileAfterFold(file, remap, fixCommitShas)
    pruneResolvedCommentsAfterHistoryRewrite(file, rewrittenCommitShas)
    const rewordedBefore = commits
      .filter((commit) => !fixCommitShas.has(commit.sha) && commitHasMessageEdit(messageEdits, commit.sha))
      .map((commit) => commit.sha)
    clearMessageEdits(
      file,
      rewordedBefore.map((sha) => remap.get(sha) ?? sha),
    )
  })

  const foldTargets =
    split.rebaseFixTargets.size > 0 ? split.rebaseFixTargets : fixTargetBySha
  const affectedCommitShas = new Set<string>()
  for (const targetSha of foldTargets.values()) {
    affectedCommitShas.add(remap.get(targetSha) ?? targetSha)
  }

  if (affectedCommitShas.size > 0) {
    const current = await readComments(repoPath, reviewBranch, baseBranch)
    const patches = await reanchorLineCommentsOnCommits(root, affectedCommitShas, current.comments)
    if (patches.size > 0) {
      await mutateComments(repoPath, reviewBranch, baseBranch, (file) => {
        file.comments = file.comments.map((comment) => patches.get(comment.id) ?? comment)
      })
    }
  }

  await stampReviewTips(repoPath, config)

  return {
    folded: fixCommits.length,
    messagesApplied: rewordMessages.length,
    ...planFields,
    headSha,
  }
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
    autoApplyDelaySeconds: config.autoApplyDelaySeconds,
  })
}

/** @deprecated Use applyReviewFixes */
export const cleanupReviewFixCommits = applyReviewFixes