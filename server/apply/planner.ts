import { execFile } from 'node:child_process'
import { access } from 'node:fs/promises'
import path from 'node:path'
import { promisify } from 'node:util'
import { ulid } from 'ulid'
import { z } from 'zod'
import {
  getCheckedOutBranch,
  getRepoRoot,
  listCommitsNotInBase,
  resolveCommitish,
  resolveForkPoint,
  type CommitSummary,
} from '../git.js'
import { isConfigReady, mutateComments, readComments, readConfig } from '../review-store.js'
import type { Comment, CommentsFile, MessageEdit } from '../schema.js'
import { resolveApplyDriver } from './doctor.js'
import { runApplyDriver, type ApplyDriver } from './driver.js'
import { questionThreadMessages } from './question-prompt.js'
import { reanchorLineCommentsOnCommits } from './reanchor-line-comments.js'
import { ensurePlanWorktree } from './worktree.js'

const execFileAsync = promisify(execFile)

export const PLAN_REPORT_BEGIN = 'BRANCH_REVIEW_REPORT_BEGIN'
export const PLAN_REPORT_END = 'BRANCH_REVIEW_REPORT_END'

const planReportSchema = z.object({
  comments: z.array(
    z.object({
      id: z.string().min(1),
      status: z.enum(['applied', 'answered', 'conflict']),
      summary: z.string().default(''),
      conflictsWith: z.array(z.string()).default([]),
    }),
  ),
  commits: z
    .array(
      z.object({
        old: z.string().min(1),
        new: z.array(z.string().min(1)).default([]),
      }),
    )
    .default([]),
})

export type PlanReport = z.infer<typeof planReportSchema>

/** Raised when two or more comments cannot all be satisfied. Nothing was applied. */
export class PlanConflictError extends Error {
  readonly status = 409
}

/** Comments that still need work: not resolved and not being applied right now. */
export function openCommentsToApply(comments: Comment[]): Comment[] {
  const open = comments.filter((comment) => comment.resolved !== true && !comment.applyingAt)
  return open.sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime())
}

function describeAnchor(comment: Comment): string {
  if (comment.kind === 'line') {
    if (
      comment.startLine !== undefined &&
      comment.startLineType !== undefined &&
      comment.startLineType !== comment.lineType
    ) {
      const label = `line comment on ${comment.path}:${comment.startLine} (${comment.startLineType})-${comment.line} (${comment.lineType})`
      return label
    }
    const start = comment.startLine === undefined ? '' : `${comment.startLine}-`
    return `line comment on ${comment.path}:${start}${comment.line}`
  }
  if (comment.kind === 'file') {
    return `file comment on ${comment.path}`
  }
  return 'commit comment'
}

function commentThread(comment: Comment): string[] {
  const lines: string[] = [comment.body]
  for (const reply of questionThreadMessages(comment)) {
    const label = reply.role === 'agent' ? 'Agent' : 'Reviewer'
    lines.push(`${label}: ${reply.body}`)
  }
  return lines
}

export type PlanPromptInput = {
  reviewBranch: string
  baseBranch: string
  commits: CommitSummary[]
  comments: Comment[]
  messageEdits: Record<string, MessageEdit>
  additiveOnly?: boolean
  regroupFixups?: boolean
}

/** Builds the one prompt that carries all open feedback to the agent. */
export function buildPlanPrompt(input: PlanPromptInput): string {
  const additiveOnly = input.additiveOnly === true
  const lines: string[] = [
    input.regroupFixups
      ? 'Plan how to regroup the commented fixup commits. Prepare detached fixup pieces only.'
      : additiveOnly
        ? 'You are applying ALL open code review comments for one git branch by adding new commits on top of HEAD.'
        : 'You are applying ALL open code review feedback for one git branch, in one pass.',
    `You are in a scratch git worktree on branch "branch-review/plan". It starts at the tip of "${input.reviewBranch}".`,
    `The base branch is "${input.baseBranch}". Only commits in ${input.baseBranch}..HEAD may change. Never commit onto the base branch.`,
    '',
    '--- Commits, oldest first ---',
  ]
  for (const commit of input.commits) {
    lines.push(`${commit.sha} ${commit.subject}`)
  }

  lines.push('', '--- Reviewer comments ---')
  for (const comment of input.comments) {
    lines.push('', `[comment ${comment.id}] ${describeAnchor(comment)} on commit ${comment.commitSha}`)
    lines.push(...commentThread(comment))
  }

  const editEntries = additiveOnly ? [] : Object.entries(input.messageEdits)
  if (editEntries.length > 0) {
    lines.push('', '--- Reviewer commit message edits ---')
    lines.push('If you rewrite one of these commits, use the new message. Otherwise leave it, the tool applies it later.')
    for (const [sha, edit] of editEntries) {
      const subject = edit.subject === undefined ? '' : ` subject: ${edit.subject}`
      const body = edit.body === undefined ? '' : ` body: ${edit.body}`
      lines.push(`commit ${sha}:${subject}${body}`)
    }
  }

  if (input.regroupFixups) {
    lines.push(
      '',
      'Use the latest reviewer instructions in each thread. Inspect git show, log and blame to identify the owning commits, including separate hunks in the same file.',
      'For each commented fixup F, use git switch --detach F^ then git restore --source=F --worktree -- .',
      'Stage only the changes for one owner at a time. Use partial staging or edit the file to the intermediate version. Keep the exact original changes.',
      'For each piece run git commit --fixup=<owner> -m "Review-Target: <owner>" with the full original SHA of an earlier non-fixup branch commit. Record each new SHA in creation order.',
      'For a redirect use one piece. For a split create separate pieces for distinct owners. The final piece must have the exact tree of F.',
      'After each group return to branch-review/plan with git switch branch-review/plan. Do not move any branch, rebase, change unrelated commits, push or skip hooks.',
      'Report one commits entry per commented fixup: old = F, new = ordered full detached piece SHAs. Report each comment as applied only if fully satisfied.',
      'For ambiguous, conflicting or unsupported requests report conflict with an explanation. Never guess, answer instead, or silently use the default target.',
    )
  } else if (additiveOnly) {
    lines.push(
      '',
      '--- Rules ---',
      '1. Read all comments before you change anything. Apply all open comments by adding new commits on top of HEAD.',
      '2. You may edit files and create new commits with git commit. Never rewrite, amend, rebase, reset, reorder, split, combine, or drop existing commits. Every existing commit up to the starting HEAD must remain an untouched ancestor of the final HEAD.',
      '3. For each code fix, use git commit --fixup=<full reviewed commit SHA> -m "Applies review comment <comment id>." -m "Review-Target: <full reviewed commit SHA>". Use the SHA listed for that comment. Never combine fixes for different commits or squash existing fixups.',
      '4. A comment that is a question needs an answer in "summary" and no code change.',
      '5. Never push. Never touch other branches or remotes. Never use --no-verify. If a hook fails, fix the cause and retry.',
      '6. If any comment cannot be applied cleanly by adding a new commit (for example it conflicts with another comment or asks to rewrite/split/combine/reorder/drop commits), mark it "conflict", explain why in "summary", and name any conflicting comments in "conflictsWith". Then stop. The tool throws away all your work when any comment conflicts.',
      '7. When you finish, no rebase may be in progress, the working tree must be clean, and HEAD must be equal to or a descendant of the starting HEAD.',
    )
  } else {
    lines.push(
      '',
      '--- Rules ---',
      '1. Read all comments before you change anything. Choose the order of work that satisfies all of them.',
      '2. You may edit files and run git (commit, rebase, reset, cherry-pick). Rebase without an interactive editor. Set GIT_SEQUENCE_EDITOR and GIT_EDITOR to scripts.',
      '3. A comment may ask to split, combine, reorder, drop or reword commits, or to change code. Do what it asks.',
      '4. A comment that is a question needs an answer in "summary" and no change.',
      '5. Keep the final tree the same as before unless a comment asks for a code change.',
      '6. Never push. Never touch other branches or remotes. Never use --no-verify. If a hook fails, fix the cause and retry.',
      '7. If some comments cannot all be satisfied, even after you try another order, mark them "conflict", explain why in "summary", and name the other comments in "conflictsWith". Then stop. The tool throws away all your work when any comment conflicts.',
      '8. When you finish, no rebase may be in progress, the working tree must be clean, and HEAD must be the final commit.',
    )
  }

  lines.push(
    '',
    'End your answer with this report. Put exactly one JSON object between the markers.',
    PLAN_REPORT_BEGIN,
    '{"comments":[{"id":"<comment id>","status":"applied | answered | conflict","summary":"<one or two sentences>","conflictsWith":["<comment id>"]}],"commits":[{"old":"<full sha>","new":["<full sha>"]}]}',
    PLAN_REPORT_END,
    '',
    'Every comment id above must appear exactly once in "comments".',
    input.regroupFixups
      ? 'Include only commented fixups and their detached pieces in "commits".'
      : '"commits" lists each old commit that changed (split, combined, reordered or rewritten) with the full SHAs of the new commits that now carry its change. Leave out commits that did not change.',
  )
  return lines.join('\n')
}

/** Reads the JSON report between the markers in the agent output. */
export function parsePlanReport(output: string): PlanReport {
  const end = output.lastIndexOf(PLAN_REPORT_END)
  const begin = end === -1 ? -1 : output.lastIndexOf(PLAN_REPORT_BEGIN, end)
  if (begin === -1 || end === -1) {
    throw new Error('The agent did not return a report, so nothing was applied.')
  }
  const raw = output.slice(begin + PLAN_REPORT_BEGIN.length, end).trim()
  const json = raw.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '')
  try {
    return planReportSchema.parse(JSON.parse(json))
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error)
    throw new Error(`The agent returned a report that could not be read, so nothing was applied.\n${detail}`)
  }
}

/** Returns the ids the report lacks, repeats, or does not know. */
export function checkReportCoverage(
  report: PlanReport,
  openIds: string[],
): { missing: string[]; repeated: string[]; unknown: string[] } {
  const known = new Set(openIds)
  const seen = new Set<string>()
  const repeated: string[] = []
  const unknown: string[] = []
  for (const entry of report.comments) {
    if (!known.has(entry.id)) {
      unknown.push(entry.id)
    } else if (seen.has(entry.id)) {
      repeated.push(entry.id)
    }
    seen.add(entry.id)
  }
  const missing = openIds.filter((id) => !seen.has(id))
  return { missing, repeated, unknown }
}

function shortId(id: string): string {
  return `#${id.slice(-8)}`
}

function quote(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  const cut = flat.length > 60 ? `${flat.slice(0, 57)}...` : flat
  return `"${cut}"`
}

/** Text for the error banner. Points at each conflicting comment. */
export function describeConflicts(
  conflicts: PlanReport['comments'],
  commentsById: Map<string, Comment>,
): string {
  const label = (id: string): string => {
    const comment = commentsById.get(id)
    if (!comment) return shortId(id)
    return `${shortId(id)} on ${comment.commitSha.slice(0, 7)} ${quote(comment.body)}`
  }
  const lines = [
    `Nothing was applied. ${conflicts.length} comment(s) conflict. Open each one to read the reply:`,
  ]
  for (const entry of conflicts) {
    lines.push(`- ${label(entry.id)}: ${entry.summary || 'No reason given.'}`)
    if (entry.conflictsWith.length > 0) {
      lines.push(`  Conflicts with: ${entry.conflictsWith.map(label).join(', ')}`)
    }
  }
  return lines.join('\n')
}

function resolveSha(candidate: string, known: string[]): string | null {
  if (known.includes(candidate)) return candidate
  if (candidate.length < 7) return null
  const matches = known.filter((sha) => sha.startsWith(candidate))
  return matches.length === 1 ? matches[0]! : null
}

export type ShaMapping = {
  /** Old commit sha to the new commit sha that carries it. */
  map: Map<string, string>
  /** Old commits whose change is identical after the rewrite. */
  sameContent: Set<string>
}

/**
 * Pairs each old commit with its new commit. Commits with the same sha or the same
 * patch id are the same change. Commits that were split, combined or rewritten pair
 * up through the agent report.
 */
export function mapOldToNewShas(input: {
  oldShas: string[]
  newShas: string[]
  oldPatchIds: Map<string, string>
  newPatchIds: Map<string, string>
  reported: PlanReport['commits']
}): ShaMapping {
  const map = new Map<string, string>()
  const sameContent = new Set<string>()
  const usedNew = new Set<string>()
  const newSet = new Set(input.newShas)

  for (const old of input.oldShas) {
    if (newSet.has(old)) {
      map.set(old, old)
      sameContent.add(old)
      usedNew.add(old)
    }
  }

  for (const old of input.oldShas) {
    if (map.has(old)) continue
    const patchId = input.oldPatchIds.get(old)
    if (!patchId) continue
    const hit = input.newShas.find(
      (candidate) => !usedNew.has(candidate) && input.newPatchIds.get(candidate) === patchId,
    )
    if (!hit) continue
    map.set(old, hit)
    sameContent.add(old)
    usedNew.add(hit)
  }

  for (const entry of input.reported) {
    const old = resolveSha(entry.old, input.oldShas)
    if (!old || map.has(old)) continue
    const targets = entry.new.map((sha) => resolveSha(sha, input.newShas))
    const target = targets.find((sha): sha is string => sha !== null)
    if (target) {
      map.set(old, target)
    }
  }

  return { map, sameContent }
}

/**
 * Moves comments, reviewed marks and message edits onto the rewritten commits.
 * Returns how many message edits were dropped because their commit was rewritten.
 */
export function remapCommentsFileAfterRewrite(
  file: CommentsFile,
  mapping: ShaMapping,
  oldShas: Set<string>,
  fallbackSha: string,
): { droppedMessageEdits: number } {
  const { map, sameContent } = mapping

  const kept: Comment[] = []
  for (const comment of file.comments) {
    const wasOnBranch = oldShas.has(comment.commitSha)
    if (wasOnBranch) {
      const unchanged = sameContent.has(comment.commitSha)
      // Keep fold anchors: a tip `fix(review):` commit still needs this comment
      // (trailer id or applyCommitSha) to find its feature-commit target.
      const neededForFold = Boolean(comment.applyCommitSha)
      if (
        comment.resolved === true &&
        comment.kind !== 'commit' &&
        !unchanged &&
        !neededForFold
      ) {
        // The anchor no longer matches a rewritten commit, so drop the resolved note.
        continue
      }
      comment.commitSha = map.get(comment.commitSha) ?? fallbackSha
    }
    if (comment.applyCommitSha && oldShas.has(comment.applyCommitSha)) {
      const next = map.get(comment.applyCommitSha)
      if (next) {
        comment.applyCommitSha = next
      }
      // When unmapped, keep the prior applyCommitSha so fold can still key by it.
    }
    kept.push(comment)
  }
  file.comments = kept

  const reviewed = new Set<string>()
  for (const sha of file.reviewedShas ?? []) {
    if (!oldShas.has(sha)) {
      reviewed.add(sha)
    } else if (sameContent.has(sha)) {
      reviewed.add(map.get(sha)!)
    }
  }
  file.reviewedShas = [...reviewed]

  let droppedMessageEdits = 0
  const nextEdits: Record<string, MessageEdit> = {}
  for (const [sha, edit] of Object.entries(file.messageEdits ?? {})) {
    if (!oldShas.has(sha)) {
      nextEdits[sha] = edit
    } else if (sameContent.has(sha)) {
      nextEdits[map.get(sha)!] = edit
    } else {
      droppedMessageEdits += 1
    }
  }
  file.messageEdits = nextEdits

  return { droppedMessageEdits }
}

async function patchIdFor(cwd: string, sha: string): Promise<string | null> {
  const { stdout: patch } = await execFileAsync('git', ['show', '--format=', '--patch', sha], {
    cwd,
    maxBuffer: 64 * 1024 * 1024,
  })
  if (patch.trim() === '') return null
  const running = execFileAsync('git', ['patch-id', '--stable'], { cwd })
  running.child.stdin?.end(patch)
  const { stdout } = await running
  const first = stdout.trim().split(/\s+/)[0]
  return first ? first : null
}

async function patchIdsFor(cwd: string, shas: string[]): Promise<Map<string, string>> {
  const ids = new Map<string, string>()
  for (const sha of shas) {
    const id = await patchIdFor(cwd, sha)
    if (id) ids.set(sha, id)
  }
  return ids
}

async function headSha(cwd: string): Promise<string> {
  const { stdout } = await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd })
  return stdout.trim()
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await access(target)
    return true
  } catch {
    return false
  }
}

/** Fails unless the scratch worktree is finished, clean, and still built on the base branch. */
async function assertPlanSettled(worktree: string, baseSha: string): Promise<void> {
  for (const name of ['rebase-merge', 'rebase-apply', 'CHERRY_PICK_HEAD', 'MERGE_HEAD']) {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--git-path', name], { cwd: worktree })
    const marker = path.resolve(worktree, stdout.trim())
    if (await pathExists(marker)) {
      throw new Error(`The agent left a ${name} in progress, so nothing was applied.`)
    }
  }
  const { stdout: status } = await execFileAsync('git', ['status', '--porcelain'], { cwd: worktree })
  if (status.trim() !== '') {
    throw new Error('The agent left uncommitted changes, so nothing was applied.')
  }
  try {
    await execFileAsync('git', ['merge-base', '--is-ancestor', baseSha, 'HEAD'], { cwd: worktree })
  } catch {
    throw new Error('The agent moved the branch off its base, so nothing was applied.')
  }
}

function backupRefName(branch: string): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-')
  return `refs/branch-review/backup/${branch}/${stamp}`
}

/**
 * Moves the review branch from `oldTip` to `newTip`. The old tip is kept under
 * `refs/branch-review/backup/`. Never pushes.
 */
export async function publishRewrittenBranch(
  root: string,
  reviewBranch: string,
  oldTip: string,
  newTip: string,
): Promise<string> {
  const backupRef = backupRefName(reviewBranch)
  await execFileAsync('git', ['update-ref', backupRef, oldTip], { cwd: root })

  const checkedOut = await getCheckedOutBranch(root)
  if (checkedOut === reviewBranch) {
    const currentTip = await headSha(root)
    if (currentTip !== oldTip) {
      throw new Error('The review branch moved while the agent worked, so nothing was applied.')
    }
    const { stdout: status } = await execFileAsync('git', ['status', '--porcelain'], { cwd: root })
    if (status.trim() !== '') {
      throw new Error(
        `"${reviewBranch}" is checked out in your clone and has uncommitted changes. Commit or stash them, then apply again.`,
      )
    }
    await execFileAsync('git', ['reset', '--keep', newTip], { cwd: root })
  } else {
    try {
      await execFileAsync('git', ['update-ref', `refs/heads/${reviewBranch}`, newTip, oldTip], {
        cwd: root,
      })
    } catch {
      throw new Error('The review branch moved while the agent worked, so nothing was applied.')
    }
  }
  return backupRef
}

async function setApplying(
  repoPath: string,
  branch: string,
  base: string,
  ids: string[],
  on: boolean,
): Promise<void> {
  const wanted = new Set(ids)
  await mutateComments(repoPath, branch, base, (file) => {
    const now = new Date().toISOString()
    for (const comment of file.comments) {
      if (!wanted.has(comment.id)) continue
      if (on) {
        comment.applyingAt = now
        delete comment.applyError
      } else {
        delete comment.applyingAt
      }
    }
  })
}

function agentReply(body: string) {
  return {
    id: ulid(),
    role: 'agent' as const,
    body,
    createdAt: new Date().toISOString(),
  }
}

async function recordConflicts(
  repoPath: string,
  branch: string,
  base: string,
  conflicts: PlanReport['comments'],
  commentsById: Map<string, Comment>,
): Promise<void> {
  const byId = new Map(conflicts.map((entry) => [entry.id, entry]))
  await mutateComments(repoPath, branch, base, (file) => {
    for (const comment of file.comments) {
      const entry = byId.get(comment.id)
      if (!entry) continue
      const others = entry.conflictsWith.map((id) => {
        const other = commentsById.get(id)
        return other ? `${shortId(id)} ${quote(other.body)}` : shortId(id)
      })
      const parts = [`Conflict: ${entry.summary || 'No reason given.'}`]
      if (others.length > 0) {
        parts.push(`Conflicts with: ${others.join(', ')}`)
      }
      parts.push('Nothing was applied. Change or remove one of the comments, then apply again.')
      const body = parts.join('\n')
      comment.replies = [...(comment.replies ?? []), agentReply(body)]
      comment.applyError = body
      delete comment.dispatched
      delete comment.dispatchedAt
    }
  })
}

export type PlanResult = {
  /** Open comments the agent handled in this run. */
  handled: number
  applied: number
  answered: number
  /** True when the review branch moved to a rewritten history. */
  rewrote: boolean
  /** Ref that keeps the tip from before the rewrite, or null when nothing moved. */
  backupRef: string | null
  droppedMessageEdits: number
}

const NOTHING_HANDLED: PlanResult = {
  handled: 0,
  applied: 0,
  answered: 0,
  rewrote: false,
  backupRef: null,
  droppedMessageEdits: 0,
}

export type WorktreePlanRun = {
  report: PlanReport
  handled: number
  applied: number
  answered: number
  rewrote: boolean
  newTip: string
  commitsBefore: CommitSummary[]
  commitsAfter: CommitSummary[]
  mapping: ShaMapping | null
}

/**
 * Runs the apply agent inside an already-prepared scratch worktree without
 * publishing the review branch or resolving comments on disk yet.
 */
export async function runPlanInWorktree(input: {
  repoPath: string
  worktree: string
  reviewBranch: string
  baseBranch: string
  baseSha: string
  commitsBefore: CommitSummary[]
  openComments: Comment[]
  messageEdits: Record<string, MessageEdit>
  additiveOnly?: boolean
  regroupFixups?: boolean
  autoApplyDriver?: ApplyDriver
  autoApplyModel?: string
  env?: NodeJS.ProcessEnv
}): Promise<WorktreePlanRun> {
  const openIds = input.openComments.map((comment) => comment.id)
  const commentsById = new Map(input.openComments.map((comment) => [comment.id, comment]))
  const tipBefore = await headSha(input.worktree)
  const driver = await resolveApplyDriver(input.autoApplyDriver)
  const additiveOnly = input.additiveOnly === true

  await setApplying(input.repoPath, input.reviewBranch, input.baseBranch, openIds, true)
  try {
    const prompt = buildPlanPrompt({
      reviewBranch: input.reviewBranch,
      baseBranch: input.baseBranch,
      commits: input.commitsBefore,
      comments: input.openComments,
      messageEdits: additiveOnly ? {} : input.messageEdits,
      additiveOnly,
      regroupFixups: input.regroupFixups,
    })
    const output = await runApplyDriver(
      driver,
      input.worktree,
      prompt,
      'history',
      input.env,
      input.autoApplyModel,
    )
    const report = parsePlanReport(output)

    const coverage = checkReportCoverage(report, openIds)
    if (coverage.missing.length + coverage.repeated.length + coverage.unknown.length > 0) {
      const parts = [
        coverage.missing.length > 0 ? `missing: ${coverage.missing.map(shortId).join(', ')}` : '',
        coverage.repeated.length > 0 ? `repeated: ${coverage.repeated.map(shortId).join(', ')}` : '',
        coverage.unknown.length > 0 ? `unknown: ${coverage.unknown.join(', ')}` : '',
      ].filter(Boolean)
      throw new Error(
        `The agent report does not match the open comments (${parts.join('; ')}). Nothing was applied.`,
      )
    }

    const conflicts = report.comments.filter((entry) => entry.status === 'conflict')
    if (conflicts.length > 0) {
      await recordConflicts(
        input.repoPath,
        input.reviewBranch,
        input.baseBranch,
        conflicts,
        commentsById,
      )
      throw new PlanConflictError(describeConflicts(conflicts, commentsById))
    }

    await assertPlanSettled(input.worktree, input.baseSha)
    if (additiveOnly) {
      try {
        await execFileAsync('git', ['merge-base', '--is-ancestor', tipBefore, 'HEAD'], {
          cwd: input.worktree,
        })
      } catch {
        throw Object.assign(
          new Error(
            'The agent rewrote existing commits, so nothing was applied. Applying comments can only add new commits. Delete or edit the comment, then try again.',
          ),
          { status: 409 },
        )
      }
    }
    const newTip = await headSha(input.worktree)
    if (input.regroupFixups) {
      const branch = await getCheckedOutBranch(input.worktree)
      if (
        branch !== 'branch-review/plan' ||
        newTip !== tipBefore ||
        report.comments.some((entry) => entry.status !== 'applied')
      ) {
        throw new PlanConflictError(
          'The regroup plan was incomplete or changed the scratch branch. Nothing was applied.',
        )
      }
    }
    const rewrote = newTip !== tipBefore
    const appliedCount = report.comments.filter((entry) => entry.status === 'applied').length
    const answeredCount = report.comments.length - appliedCount

    let commitsAfter = input.commitsBefore
    let mapping: ShaMapping | null = null
    if (rewrote) {
      commitsAfter = await listCommitsNotInBase(input.worktree, input.baseBranch, newTip)
      if (additiveOnly) {
        const existing = new Set(input.commitsBefore.map((commit) => commit.sha))
        for (const commit of commitsAfter) {
          if (existing.has(commit.sha)) continue
          const ids = [...commit.body.matchAll(/Applies review comment ([0-9A-Z]+)/g)]
          const id = ids[0]?.[1]
          const target = id && commentsById.get(id)?.commitSha
          const reviewed = input.commitsBefore.find((entry) => entry.sha === target)
          const targets = commit.body
            .split('\n')
            .filter((line) => line.startsWith('Review-Target:'))
          if (
            !reviewed ||
            commit.isMerge ||
            ids.length !== 1 ||
            targets.length !== 1 ||
            targets[0] !== `Review-Target: ${target}` ||
            commit.subject !== `fixup! ${reviewed.subject}`
          ) {
            throw new PlanConflictError(
              `Invalid review fixup ${commit.shortSha}. Nothing was applied.`,
            )
          }
        }
      }
      const oldShas = input.commitsBefore.map((commit) => commit.sha)
      const newShas = commitsAfter.map((commit) => commit.sha)
      const oldPatchIds = await patchIdsFor(input.worktree, oldShas)
      const newPatchIds = await patchIdsFor(input.worktree, newShas)
      mapping = mapOldToNewShas({
        oldShas,
        newShas,
        oldPatchIds,
        newPatchIds,
        reported: report.commits,
      })
    }

    const result: WorktreePlanRun = {
      report,
      handled: report.comments.length,
      applied: appliedCount,
      answered: answeredCount,
      rewrote,
      newTip,
      commitsBefore: input.commitsBefore,
      commitsAfter,
      mapping,
    }
    return result
  } finally {
    await setApplying(input.repoPath, input.reviewBranch, input.baseBranch, openIds, false).catch(
      () => {},
    )
  }
}

/** Applies a completed worktree plan report and SHA mapping to a comments file in place. */
export function applyPlanReportToCommentsFile(
  file: CommentsFile,
  planRun: WorktreePlanRun,
): { droppedMessageEdits: number } {
  const oldShaSet = new Set(planRun.commitsBefore.map((commit) => commit.sha))
  const summaryById = new Map(planRun.report.comments.map((entry) => [entry.id, entry.summary]))
  const applyShaByCommentId = new Map<string, string>()
  const trailerPattern = /Applies review comment ([0-9A-Z]+)/g
  for (const commit of planRun.commitsAfter) {
    if (oldShaSet.has(commit.sha)) continue
    for (const match of commit.body.matchAll(trailerPattern)) {
      const id = match[1]
      if (id) {
        applyShaByCommentId.set(id, commit.sha)
      }
    }
  }
  const now = new Date().toISOString()

  for (const comment of file.comments) {
    if (!summaryById.has(comment.id)) continue
    const summary = summaryById.get(comment.id) ?? ''
    if (summary.trim() !== '') {
      comment.replies = [...(comment.replies ?? []), agentReply(summary.trim())]
    }
    const applySha = applyShaByCommentId.get(comment.id)
    if (applySha) {
      comment.applyCommitSha = applySha
    }
    comment.resolved = true
    comment.resolvedAt = now
    delete comment.applyingAt
    delete comment.applyError
    delete comment.dispatched
    delete comment.dispatchedAt
  }

  let droppedMessageEdits = 0
  if (planRun.mapping) {
    const remapResult = remapCommentsFileAfterRewrite(
      file,
      planRun.mapping,
      oldShaSet,
      planRun.newTip,
    )
    droppedMessageEdits = remapResult.droppedMessageEdits
  }

  const result = { droppedMessageEdits }
  return result
}

/**
 * Gathers all open comments, lets one agent run satisfy all of them on a scratch
 * branch, and publishes the result only when no comment conflicts and the checks pass.
 * Call it while holding the repo apply lock.
 */
export async function planOpenComments(
  repoPath: string,
  options: { env?: NodeJS.ProcessEnv } = {},
): Promise<PlanResult> {
  const config = await readConfig(repoPath)
  if (!isConfigReady(config)) {
    return NOTHING_HANDLED
  }
  const reviewBranch = config.reviewBranch!
  const baseBranch = config.baseBranch
  const root = await getRepoRoot(repoPath)

  const before = await readComments(repoPath, reviewBranch, baseBranch)
  const open = openCommentsToApply(before.comments)
  if (open.length === 0) {
    return NOTHING_HANDLED
  }

  const oldTip = await resolveCommitish(root, reviewBranch)
  const baseSha = await resolveForkPoint(root, baseBranch, reviewBranch)
  const commitsBefore = await listCommitsNotInBase(root, baseBranch, reviewBranch)
  const worktree = await ensurePlanWorktree(root, reviewBranch)

  const planRun = await runPlanInWorktree({
    repoPath,
    worktree,
    reviewBranch,
    baseBranch,
    baseSha,
    commitsBefore,
    openComments: open,
    messageEdits: before.messageEdits ?? {},
    autoApplyDriver: config.autoApplyDriver,
    autoApplyModel: config.autoApplyModel,
    env: options.env,
  })

  let backupRef: string | null = null
  if (planRun.rewrote) {
    backupRef = await publishRewrittenBranch(root, reviewBranch, oldTip, planRun.newTip)
  }

  let droppedMessageEdits = 0
  await mutateComments(repoPath, reviewBranch, baseBranch, (file) => {
    const applied = applyPlanReportToCommentsFile(file, planRun)
    droppedMessageEdits = applied.droppedMessageEdits
  })

  if (planRun.mapping) {
    const changedShas = new Set<string>()
    for (const [old, next] of planRun.mapping.map) {
      if (old !== next) changedShas.add(next)
    }
    const current = await readComments(repoPath, reviewBranch, baseBranch)
    const patches = await reanchorLineCommentsOnCommits(root, changedShas, current.comments)
    if (patches.size > 0) {
      await mutateComments(repoPath, reviewBranch, baseBranch, (file) => {
        file.comments = file.comments.map((comment) => patches.get(comment.id) ?? comment)
      })
    }
  }

  const result: PlanResult = {
    handled: planRun.handled,
    applied: planRun.applied,
    answered: planRun.answered,
    rewrote: planRun.rewrote,
    backupRef,
    droppedMessageEdits,
  }
  return result
}
