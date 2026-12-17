import { execFile } from 'node:child_process'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import {
  COMMENT_ID_TRAILER,
  isFixupCommit as isFoldableFixCommit,
  isGitFixupCommit,
  isReviewFixCommit,
} from '../../src/fixup.js'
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
import { resolveApplyDriver } from './doctor.js'
import { runApplyDriver } from './driver.js'
import {
  applyPlanReportToCommentsFile,
  openCommentsToApply,
  PlanConflictError,
  publishRewrittenBranch,
  runPlanInWorktree,
  type WorktreePlanRun,
} from './planner.js'
import { latestReviewerInstruction } from './question-prompt.js'
import { reanchorLineCommentsOnCommits } from './reanchor-line-comments.js'
import { ensurePlanWorktree } from './worktree.js'

export { isFoldableFixCommit, isGitFixupCommit, isReviewFixCommit }

const execFileAsync = promisify(execFile)

const REVIEW_TARGET = /^Review-Target: ([a-f0-9]{40,64})$/m
type Piece = { sha: string; target: string; subject: string }

/** Raised when rebasing fix-up commits hits a conflict. Nothing was applied. */
export class RebaseConflictError extends Error {
  readonly status = 409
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
  const targets = new Set<string>()
  const linked = byApplySha.get(fix.sha)
  if (linked) targets.add(linked.commitSha)
  for (const match of fix.body.matchAll(new RegExp(COMMENT_ID_TRAILER, 'g'))) {
    const comment = byId.get(match[1]!)
    if (comment) targets.add(comment.commitSha)
  }
  for (const match of fix.body.matchAll(new RegExp(REVIEW_TARGET, 'gm'))) {
    const recorded = match[1]!
    if (branchShas.has(recorded)) targets.add(recorded)
  }
  if (targets.size > 1) throw new Error(`Conflicting review targets for ${fix.shortSha}.`)
  const [target] = targets
  return target && branchShas.has(target) ? target : undefined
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

  const preceding = commits.slice(0, fixIndex).filter((commit) => !fixShaSet.has(commit.sha))
  const exact = preceding.filter((commit) => commit.subject === targetQuery)
  const matches = exact.length
    ? exact
    : preceding.filter(
        (commit) =>
          commit.subject.startsWith(targetQuery) ||
          (targetQuery.length >= 7 && commit.sha.startsWith(targetQuery)),
      )
  if (matches.length > 1) {
    throw new Error(`Ambiguous fixup ${fixCommit.shortSha}. Specify the target SHA.`)
  }
  return matches[0]?.sha
}

function directFixTargetSha(
  fix: CommitSummary,
  commits: CommitSummary[],
  fixShaSet: Set<string>,
  byId: Map<string, Comment>,
  byApplySha: Map<string, Comment>,
  branchShas: Set<string>,
): string | undefined {
  if (isReviewFixCommit(fix) || byApplySha.has(fix.sha) || REVIEW_TARGET.test(fix.body)) {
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
  pieces: Map<string, Piece[]> = new Map(),
): Map<string, string> {
  const byId = new Map(comments.map((c) => [c.id, c]))
  const byApplySha = new Map<string, Comment>()
  for (const comment of comments) {
    if (comment.applyCommitSha) {
      const previous = byApplySha.get(comment.applyCommitSha)
      if (previous && previous.commitSha !== comment.commitSha) {
        throw new Error(`Conflicting review targets for ${comment.applyCommitSha}.`)
      }
      byApplySha.set(comment.applyCommitSha, comment)
    }
  }

  const branchShas = new Set(commits.map((c) => c.sha))
  const fixShaSet = new Set(fixCommits.map((c) => c.sha))
  const fixBySha = new Map(fixCommits.map((c) => [c.sha, c]))
  const index = indexBySha(commits)
  const targets = new Map<string, string>()

  for (const fix of fixCommits) {
    let targetSha =
      pieces.get(fix.sha)?.[0]?.target ??
      directFixTargetSha(fix, commits, fixShaSet, byId, byApplySha, branchShas)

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
      const group = pieces.get(targetSha)
      if (group && group.length > 1) {
        throw new PlanConflictError(
          `Fixup ${fix.shortSha} needs a target because its parent is being split.`,
        )
      }
      const nestedTarget =
        group?.[0]?.target ??
        directFixTargetSha(nestedFix, commits, fixShaSet, byId, byApplySha, branchShas)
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
  const afterShas = commitsAfter.map((commit) => commit.sha)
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

export type ApplyReviewFixesMode = 'comments' | 'cleanup'

export type ApplyReviewFixesOptions = {
  /** Environment for the agent process. Tests pass a fake agent command here. */
  env?: NodeJS.ProcessEnv
  /**
   * Explicit stage to run:
   * - `'comments'`: apply open comments only by adding new commits (never folds fixups or applies message edits).
   * - `'cleanup'`: apply fixup guidance, fold fixes and write saved messages.
   * When omitted, applies ordinary comments first, otherwise runs cleanup.
   */
  mode?: ApplyReviewFixesMode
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
 * Staged apply and cleanup for the review branch. Runs in a scratch worktree and
 * publishes the review branch only when every step succeeds with no conflicts:
 * - Stage 1 adds fixes for ordinary comments without rewriting history.
 * - Stage 2 applies fixup commit instructions and saved messages during autosquash.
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

  const fixCommitsInitial = commitsInitial.filter(isFoldableFixCommit)
  const fixes = new Set(fixCommitsInitial.map((commit) => commit.sha))
  const isGuidance = (comment: Comment) => comment.kind === 'commit' && fixes.has(comment.commitSha)
  const open = openCommentsToApply(commentsFileInitial.comments)
  const guidance = open.filter(isGuidance)
  const openComments = open.filter((comment) => !isGuidance(comment))
  const initialMessageEdits = commentsFileInitial.messageEdits ?? {}
  const initialEditShas = messageEditShasOnBranch(commitsInitial, initialMessageEdits)

  const requestedMode = options.mode
  if (requestedMode === 'cleanup') {
    if (openComments.length > 0) {
      throw Object.assign(
        new Error(
          'Cannot clean up commits while open comments remain. Apply or delete open comments first.',
        ),
        { status: 400 },
      )
    }
    if (fixCommitsInitial.length === 0 && initialEditShas.length === 0) {
      throw Object.assign(
        new Error(
          'Nothing to clean up. There are no fixup commits and no commit message edits.',
        ),
        { status: 400 },
      )
    }
  } else if (requestedMode === 'comments') {
    if (!openComments.length && guidance.length) {
      throw new PlanConflictError(
        'Use Clean up commits to apply fixup instructions and rewrite history.',
      )
    }
    if (openComments.length === 0) {
      throw Object.assign(new Error('Nothing to apply. There are no open comments.'), {
        status: 400,
      })
    }
  } else if (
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

  const runCommentsStage = openComments.length > 0
  const worktree = await ensurePlanWorktree(root, reviewBranch)

  let planRun: WorktreePlanRun | null = null
  let postFold: FoldPassResult | null = null

  if (runCommentsStage || guidance.length) {
    planRun = await runPlanInWorktree({
      repoPath,
      worktree,
      reviewBranch,
      baseBranch,
      baseSha,
      commitsBefore: commitsInitial,
      openComments: runCommentsStage ? openComments : guidance,
      messageEdits: {},
      additiveOnly: runCommentsStage,
      regroupFixups: !runCommentsStage,
      autoApplyDriver: config.autoApplyDriver,
      autoApplyModel: config.autoApplyModel,
      env: options.env,
    })
  }
  if (!runCommentsStage) {
    const pieces = await validateRegroupPlan(worktree, commitsInitial, guidance, planRun)
    postFold = await runFoldAndRewordInWorktree({
      pieces,
      config,
      env: options.env,
      oldTip,
      worktree,
      baseBranch,
      baseSha,
      commits: commitsInitial,
      fixCommits: fixCommitsInitial,
      comments: commentsFileInitial.comments,
      messageEdits: initialMessageEdits,
    })
    const { remap } = postFold
    for (const entry of planRun?.report.comments ?? []) {
      const source = guidance.find((comment) => comment.id === entry.id)!.commitSha
      const owners = pieces.get(source)!.map(({ target }) => remap.get(target)!.slice(0, 10))
      entry.summary = `Folded into ${owners.join(', ')}.`
    }
  }

  const finalTip = (await gitStdout(worktree, ['rev-parse', 'HEAD'])).trim()
  let backupRef: string | null = null
  let droppedMessageEdits = 0
  await mutateComments(repoPath, reviewBranch, baseBranch, async (file) => {
    if (postFold) {
      const current = file.comments.filter((comment) => !comment.resolved)
      if (
        reviewInstructions(current) !== reviewInstructions(guidance) ||
        JSON.stringify(file.messageEdits ?? {}) !== JSON.stringify(initialMessageEdits)
      ) {
        throw new PlanConflictError(
          'Review instructions changed during cleanup. Nothing was applied.',
        )
      }
    }
    if (finalTip !== oldTip) {
      backupRef = await publishRewrittenBranch(root, reviewBranch, oldTip, finalTip)
    }
    if (planRun) {
      const planApplied = applyPlanReportToCommentsFile(file, planRun)
      droppedMessageEdits = planApplied.droppedMessageEdits
    }
    if (postFold) {
      applyFoldPassToCommentsFile(file, postFold)
    }
  })

  const changedCommitShas = collectChangedCommitShas(null, planRun, postFold)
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

  const folded = postFold?.foldedCount ?? 0
  const messagesApplied = postFold?.messagesApplied ?? 0
  const result: ApplyReviewFixesResult = {
    folded,
    messagesApplied,
    commentsApplied: planRun?.applied ?? 0,
    commentsAnswered: planRun?.answered ?? 0,
    historyRewritten: Boolean(postFold && guidance.length),
    backupRef,
    messageEditsDropped: droppedMessageEdits,
    headSha: finalTip,
  }
  return result
}

function reviewInstructions(comments: Comment[]): string {
  const threads = comments
    .map(({ id, commitSha, body, replies }) => ({ id, commitSha, body, replies }))
    .sort((a, b) => a.id.localeCompare(b.id))
  const snapshot = JSON.stringify(threads)
  return snapshot
}

async function validateRegroupPlan(
  cwd: string,
  commits: CommitSummary[],
  guidance: Comment[],
  plan: WorktreePlanRun | null,
): Promise<Map<string, Piece[]>> {
  const groups = new Map<string, Piece[]>()
  if (!plan) return groups
  const expected = new Set(guidance.map((comment) => comment.commitSha))
  const used = new Set(commits.map((commit) => commit.sha))
  for (const { old, new: shas } of plan.report.commits) {
    if (!expected.delete(old) || !shas.length) {
      throw new PlanConflictError('Unexpected or empty fixup group. Nothing was applied.')
    }
    const index = commits.findIndex((commit) => commit.sha === old)
    const owners = commits.slice(0, index).filter((commit) => !isFoldableFixCommit(commit))
    const pieces: Piece[] = []
    let parent = (await gitStdout(cwd, ['rev-parse', `${old}^`])).trim()
    const originalParent = parent
    let tree = (await gitStdout(cwd, ['rev-parse', `${parent}^{tree}`])).trim()
    const changes: string[] = []
    for (const sha of shas) {
      if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(sha) || used.has(sha)) {
        throw new PlanConflictError('Invalid or repeated regroup commit. Nothing was applied.')
      }
      used.add(sha)
      const details = await gitStdout(cwd, ['show', '-s', '--format=%P%x00%T%x00%s%x00%b', sha])
      const [parents, nextTree, subject, body] = details.split('\0')
      const target = body?.trim().match(/^Review-Target: ([a-f0-9]+)$/)?.[1]
      const owner = owners.find((commit) => commit.sha === target)
      if (
        !owner ||
        parents !== parent ||
        !nextTree ||
        tree === nextTree ||
        subject !== `fixup! ${owner.subject}` ||
        pieces.some((piece) => piece.target === target)
      ) {
        throw new PlanConflictError(
          `Invalid piece or owner for ${old.slice(0, 10)}. Nothing was applied.`,
        )
      }
      if (shas.length > 1) {
        const lines = await changedLines(cwd, parent, sha)
        changes.push(...lines)
      }
      pieces.push({ sha, target: owner.sha, subject })
      parent = sha
      tree = nextTree
    }
    const originalTree = await gitStdout(cwd, ['rev-parse', `${old}^{tree}`])
    if (tree !== originalTree.trim()) {
      throw new PlanConflictError(
        'The pieces do not reproduce the original fixup. Nothing was applied.',
      )
    }
    if (pieces.length > 1) {
      const original = await changedLines(cwd, originalParent, old)
      original.sort()
      changes.sort()
      if (JSON.stringify(original) !== JSON.stringify(changes)) {
        throw new PlanConflictError(
          'The split added or removed unrelated edits. Nothing was applied.',
        )
      }
    }
    for (const comment of guidance.filter((entry) => entry.commitSha === old)) {
      const instruction = latestReviewerInstruction(comment)
      if (pieces.length === 1 && /\b(split|pieces|separate|divide)\b/i.test(instruction)) {
        throw new PlanConflictError('The agent did not split the fixup. Nothing was applied.')
      }
      for (const [prefix] of instruction.matchAll(/\b[a-f0-9]{7,64}\b/gi)) {
        const matches = owners.filter((commit) => commit.sha.startsWith(prefix.toLowerCase()))
        if (matches.length !== 1 || !pieces.some((piece) => piece.target === matches[0]!.sha)) {
          throw new PlanConflictError(
            `Cannot confirm requested owner ${prefix}. Nothing was applied.`,
          )
        }
      }
    }
    groups.set(old, pieces)
  }
  if (expected.size) {
    throw new PlanConflictError(
      'Missing fixup instructions in the regroup plan. Nothing was applied.',
    )
  }
  return groups
}

/** Checks for temporary edits that cancel out across pieces despite an identical final tree. */
async function changedLines(cwd: string, from: string, to: string): Promise<string[]> {
  const patch = await gitStdout(cwd, [
    'diff',
    '--no-renames',
    '--no-ext-diff',
    '--no-textconv',
    '--no-color',
    '-U0',
    from,
    to,
  ])
  const changes: string[] = []
  let file = ''
  let inHunk = false
  for (const line of patch.split('\n')) {
    if (line.startsWith('diff --git ')) {
      file = line
      inHunk = false
    } else if (line.startsWith('@@ ')) {
      inHunk = true
    } else if (inHunk && /^[+-]/.test(line)) {
      changes.push(`${file}\0${line}`)
    } else if (/^(Binary files|old mode|new mode)/.test(line)) {
      throw new PlanConflictError('Cannot verify a split with binary or mode changes.')
    }
  }
  return changes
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

type FoldInput = {
  pieces: Map<string, Piece[]>
  config: ReviewConfig
  env?: NodeJS.ProcessEnv
  oldTip: string
  worktree: string
  baseBranch: string
  baseSha: string
  commits: CommitSummary[]
  fixCommits: CommitSummary[]
  comments: Comment[]
  messageEdits: Record<string, MessageEdit>
}

async function runFoldAndRewordInWorktree(input: FoldInput): Promise<FoldPassResult> {
  const fixCommitShas = new Set(input.fixCommits.map((commit) => commit.sha))
  const fixTargetBySha = resolveReviewFixTargets(
    input.commits,
    input.fixCommits,
    input.comments,
    input.pieces,
  )
  await runInteractiveRebase(input, fixTargetBySha)

  const commitsAfter = await listCommitsNotInBase(input.worktree, input.baseBranch, 'HEAD')
  const remap = buildShaRemapAfterFold(input.commits, fixCommitShas, commitsAfter)

  const affectedTargetsAfterRemap = new Set<string>()
  for (const [fixSha, targetSha] of fixTargetBySha) {
    const next = remap.get(targetSha)!
    remap.set(fixSha, next)
    affectedTargetsAfterRemap.add(next)
    for (const piece of input.pieces.get(fixSha) ?? []) {
      affectedTargetsAfterRemap.add(remap.get(piece.target)!)
    }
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
    messagesApplied: rewordedShasAfterRemap.length,
  }
  return result
}

async function runInteractiveRebase(input: FoldInput, targets: Map<string, string>): Promise<void> {
  const cwd = input.worktree
  const dir = await mkdtemp(path.join(tmpdir(), 'branch-review-rebase-'))
  const env = {
    ...process.env,
    BRANCH_REVIEW_REBASE: dir,
    BRANCH_REVIEW_EDITOR: fileURLToPath(new URL('./autosquash-editor.mjs', import.meta.url)),
    GIT_SEQUENCE_EDITOR: 'node "$BRANCH_REVIEW_EDITOR"',
    GIT_EDITOR: ':',
  }
  const rebase = ['-c', 'rebase.abbreviateCommands=false', '-c', 'rerere.enabled=false', 'rebase']
  try {
    const plan = input.commits.map((commit) => {
      const edit = input.messageEdits[commit.sha]
      const target = targets.get(commit.sha)
      if (edit && target) throw new Error('Cannot reword a fixup that will be removed.')
      const message = edit ? formatCommitMessage(commit, edit) : undefined
      return { sha: commit.sha, target, message, pieces: input.pieces.get(commit.sha) }
    })
    await writeFile(path.join(dir, 'plan.json'), JSON.stringify(plan))
    let args = [
      '-i',
      '--autosquash',
      '--no-update-refs',
      '--no-autostash',
      '--empty=keep',
      input.baseSha,
    ]
    const attempted = new Set<string>()
    while (true) {
      try {
        await gitStdout(cwd, [...rebase, ...args], env)
        break
      } catch (error) {
        const unmerged = await gitStdout(cwd, ['diff', '--name-only', '--diff-filter=U', '-z'])
        if (!unmerged) throw error
        const replay = (await gitStdout(cwd, ['rev-parse', 'REBASE_HEAD'])).trim()
        const piece = [...input.pieces.values()].flat().find((entry) => entry.sha === replay)
        const commit = piece ?? input.commits.find((entry) => entry.sha === replay)
        if (attempted.has(replay) || !commit) {
          throw error
        }
        attempted.add(replay)
        const paths = unmerged.split('\0').filter(Boolean)
        await resolveRebaseConflict(input, commit, piece?.target ?? targets.get(replay), paths)
        args = ['--continue']
      }
    }
    const trees = await gitStdout(cwd, ['rev-parse', `${input.oldTip}^{tree}`, 'HEAD^{tree}'])
    const [before, after] = trees.trim().split('\n')
    if (before !== after) throw new Error('The final tree differs from the original review tip.')
    const status = await gitStdout(cwd, ['status', '--porcelain'])
    if (status) throw new Error('The rebase left uncommitted changes.')
  } catch (error) {
    await gitStdout(cwd, ['rebase', '--abort']).catch(() => {})
    const detail = error instanceof Error ? error.message : String(error)
    throw new RebaseConflictError(`Nothing was applied. Could not complete the rebase.\n${detail}`)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function resolveRebaseConflict(
  input: FoldInput,
  commit: Pick<CommitSummary, 'sha' | 'subject'>,
  target: string | undefined,
  paths: string[],
): Promise<void> {
  const cwd = input.worktree
  const before = await conflictState(cwd)
  const driver = await resolveApplyDriver(input.config.autoApplyDriver)
  const prompt = [
    'Resolve only the current Git rebase conflict in this scratch worktree.',
    `Replaying ${commit.sha} (${commit.subject}). Original final tree: ${input.oldTip}.`,
    target
      ? `Fold this fix into reviewed commit ${target}.`
      : 'Replay this later commit separately.',
    `Only edit these unmerged paths: ${JSON.stringify(paths)}.`,
    'Keep the change in its reviewed commit. Preserve the intent of later commits when replayed.',
    'Use the current patch and index stages for context. Do not copy the final tree over intermediate commits.',
    'Do not stage, commit, change history, run rebase, push, or touch any other worktree.',
    'If unsure, leave conflicts intact. Otherwise remove conflict markers and finish with BRANCH_REVIEW_RESOLVED.',
  ].join('\n')
  const output = await runApplyDriver(
    driver,
    cwd,
    prompt,
    'edit',
    input.env,
    input.config.autoApplyModel,
  )
  const after = await conflictState(cwd)
  if (before !== after || !output.trim().endsWith('BRANCH_REVIEW_RESOLVED')) {
    throw new Error(`The agent did not safely resolve ${commit.sha}.`)
  }
  await gitStdout(cwd, ['--literal-pathspecs', 'add', '-A', '--', ...paths])
  const remaining = await gitStdout(cwd, ['ls-files', '-u'])
  const unstaged = await gitStdout(cwd, ['diff', '--name-only'])
  const untracked = await gitStdout(cwd, ['ls-files', '--others', '--exclude-standard'])
  if (remaining || unstaged || untracked) {
    throw new Error('Unresolved conflicts or unrelated changes remain.')
  }
  await gitStdout(cwd, ['--literal-pathspecs', 'diff', '--cached', '--check', '--', ...paths])
}

async function conflictState(cwd: string): Promise<string> {
  const gitDir = (await gitStdout(cwd, ['rev-parse', '--absolute-git-dir'])).trim()
  const state = await Promise.all([
    gitStdout(cwd, ['rev-parse', 'HEAD', 'REBASE_HEAD']),
    gitStdout(cwd, ['diff', '--cached', '--raw', '--no-abbrev', '-z']),
    gitStdout(cwd, ['ls-files', '--unmerged', '-z']),
    readFile(path.join(gitDir, 'rebase-merge', 'git-rebase-todo'), 'utf8'),
    readFile(path.join(gitDir, 'rebase-merge', 'head-name'), 'utf8'),
  ])
  return state.join('\0')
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