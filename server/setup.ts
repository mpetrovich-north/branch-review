import { execFile } from 'node:child_process'
import { access, appendFile, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { detectDrivers, type DriversReport } from './apply/doctor.js'
import { getRepoRoot } from './git.js'
import { readConfig } from './review-store.js'

const execFileAsync = promisify(execFile)

const MIN_NODE_MAJOR = 22
const SERVER_NAME = 'branch-review'

/** Folder that holds `bin/`, `server/` and the files `init` copies. */
export function appRoot(): string {
  return path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
}

function mcpBinPath(root: string): string {
  return path.join(root, 'bin', 'branch-review-mcp.js')
}

type McpEntry = Record<string, unknown>
type McpFile = { mcpServers?: Record<string, McpEntry> } & Record<string, unknown>

/** Entry for `.cursor/mcp.json`. Cursor resolves `${workspaceFolder}` in `env`. */
export function cursorMcpEntry(root: string): McpEntry {
  return {
    type: 'stdio',
    command: 'node',
    args: [mcpBinPath(root)],
    env: { BRANCH_REVIEW_REPO: '${workspaceFolder}' },
  }
}

/** Entry for Claude Code's project `.mcp.json`. The server starts in the repo, so no env is needed. */
export function claudeMcpEntry(root: string): McpEntry {
  return {
    command: 'node',
    args: [mcpBinPath(root)],
  }
}

export type MergeOutcome =
  | { kind: 'created'; text: string }
  | { kind: 'updated'; text: string }
  | { kind: 'unchanged'; text: string }
  | { kind: 'conflict'; text: null }
  | { kind: 'unreadable'; text: null }

/**
 * Adds the `branch-review` entry to an MCP config file's text.
 *
 * Other servers in the file are kept. An existing, different `branch-review`
 * entry is left alone unless `force` is set.
 */
export function mergeMcpConfig(
  existing: string | null,
  entry: McpEntry,
  force: boolean,
): MergeOutcome {
  let file: McpFile = {}
  if (existing !== null) {
    try {
      const parsed: unknown = JSON.parse(existing)
      if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return { kind: 'unreadable', text: null }
      }
      file = parsed as McpFile
    } catch {
      return { kind: 'unreadable', text: null }
    }
  }

  const servers = { ...(file.mcpServers ?? {}) }
  const current = servers[SERVER_NAME]
  if (current !== undefined && JSON.stringify(current) === JSON.stringify(entry)) {
    return { kind: 'unchanged', text: existing ?? '' }
  }
  if (current !== undefined && !force) {
    return { kind: 'conflict', text: null }
  }

  servers[SERVER_NAME] = entry
  const next = { ...file, mcpServers: servers }
  return {
    kind: existing === null ? 'created' : 'updated',
    text: `${JSON.stringify(next, null, 2)}\n`,
  }
}

async function readIfExists(file: string): Promise<string | null> {
  try {
    return await readFile(file, 'utf8')
  } catch {
    return null
  }
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file)
    return true
  } catch {
    return false
  }
}

export type InitReport = {
  repoRoot: string
  /** One human line per file or step. */
  lines: string[]
  /** True when something needs the user's attention. */
  needsAttention: boolean
}

async function writeMcpConfig(
  report: InitReport,
  repoRoot: string,
  relative: string,
  entry: McpEntry,
  force: boolean,
): Promise<void> {
  const file = path.join(repoRoot, relative)
  const existing = await readIfExists(file)
  const outcome = mergeMcpConfig(existing, entry, force)

  if (outcome.kind === 'unreadable') {
    report.lines.push(`skipped  ${relative}  (not valid JSON, fix it by hand)`)
    report.needsAttention = true
    return
  }
  if (outcome.kind === 'conflict') {
    report.lines.push(
      `skipped  ${relative}  (has a different "${SERVER_NAME}" entry, run again with --force to replace it)`,
    )
    report.needsAttention = true
    return
  }
  if (outcome.kind === 'unchanged') {
    report.lines.push(`ok       ${relative}  (already set up)`)
    return
  }

  await mkdir(path.dirname(file), { recursive: true })
  await writeFile(file, outcome.text, 'utf8')
  report.lines.push(`${outcome.kind}  ${relative}`)
}

async function copyTemplate(
  report: InitReport,
  root: string,
  repoRoot: string,
  relative: string,
  force: boolean,
): Promise<void> {
  const source = path.join(root, relative)
  const target = path.join(repoRoot, relative)
  const sourceText = await readFile(source, 'utf8')
  const targetText = await readIfExists(target)

  if (targetText === sourceText) {
    report.lines.push(`ok       ${relative}  (already set up)`)
    return
  }
  if (targetText !== null && !force) {
    report.lines.push(
      `skipped  ${relative}  (exists and differs, run again with --force to replace it)`,
    )
    report.needsAttention = true
    return
  }

  await mkdir(path.dirname(target), { recursive: true })
  await copyFile(source, target)
  report.lines.push(`${targetText === null ? 'created' : 'updated'}  ${relative}`)
}

/** The config files hold this machine's absolute path, so they must not be committed. */
const MACHINE_SPECIFIC_FILES = ['.cursor/mcp.json', '.mcp.json']

async function excludeMachineSpecificFiles(report: InitReport, repoRoot: string): Promise<void> {
  const { stdout } = await execFileAsync('git', ['rev-parse', '--git-path', 'info/exclude'], {
    cwd: repoRoot,
  })
  const excludePath = path.resolve(repoRoot, stdout.trim())
  const current = (await readIfExists(excludePath)) ?? ''
  const present = new Set(current.split(/\r?\n/).map((line) => line.trim()))
  const missing = MACHINE_SPECIFIC_FILES.filter((name) => !present.has(name))
  if (missing.length === 0) {
    return
  }

  await mkdir(path.dirname(excludePath), { recursive: true })
  const prefix = current === '' || current.endsWith('\n') ? '' : '\n'
  await appendFile(excludePath, `${prefix}${missing.join('\n')}\n`, 'utf8')
  report.lines.push(`ok       .git/info/exclude  (keeps ${missing.join(' and ')} out of commits)`)
}

/**
 * Wires a repository for both Cursor and Claude Code:
 * the MCP server entry, the Cursor rule, and the Claude slash command.
 */
export async function initRepo(
  repo: string,
  options: { force?: boolean; root?: string } = {},
): Promise<InitReport> {
  const force = options.force ?? false
  const root = options.root ?? appRoot()
  const repoRoot = await getRepoRoot(path.resolve(repo))
  const report: InitReport = { repoRoot, lines: [], needsAttention: false }

  await writeMcpConfig(report, repoRoot, '.cursor/mcp.json', cursorMcpEntry(root), force)
  await copyTemplate(report, root, repoRoot, '.cursor/rules/branch-review.mdc', force)
  await writeMcpConfig(report, repoRoot, '.mcp.json', claudeMcpEntry(root), force)
  await copyTemplate(report, root, repoRoot, '.claude/commands/apply-branch-review.md', force)
  await excludeMachineSpecificFiles(report, repoRoot)

  return report
}

export type Check = { name: string; ok: boolean; detail: string; hint?: string }

async function gitVersion(): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('git', ['--version'])
    return stdout.trim().replace(/^git version\s+/, '')
  } catch {
    return null
  }
}

export type DoctorReport = {
  checks: Check[]
  drivers: DriversReport
  repo: { root: string; lines: string[] } | null
  /** False when something required is missing. */
  healthy: boolean
}

function describeMcpFile(text: string | null, entry: McpEntry): string {
  if (text === null) {
    return 'missing'
  }
  const outcome = mergeMcpConfig(text, entry, false)
  if (outcome.kind === 'unchanged') return 'set up'
  if (outcome.kind === 'unreadable') return 'not valid JSON'
  if (outcome.kind === 'conflict') return 'points somewhere else'
  return 'no branch-review entry'
}

async function describeRepo(
  repo: string,
  root: string,
): Promise<{ root: string; lines: string[] } | null> {
  let repoRoot: string
  try {
    repoRoot = await getRepoRoot(path.resolve(repo))
  } catch {
    return null
  }

  const lines: string[] = []
  const config = await readConfig(repoRoot)
  if (config?.reviewBranch) {
    lines.push(`review    ${config.reviewBranch} against ${config.baseBranch}`)
    lines.push(`apply     ${config.autoApplyDriver ?? 'automatic (first installed agent)'}`)
  } else {
    lines.push('review    no branch chosen yet, pick one in the UI')
  }

  const cursorText = await readIfExists(path.join(repoRoot, '.cursor/mcp.json'))
  const claudeText = await readIfExists(path.join(repoRoot, '.mcp.json'))
  lines.push(`cursor    .cursor/mcp.json ${describeMcpFile(cursorText, cursorMcpEntry(root))}`)
  lines.push(`claude    .mcp.json ${describeMcpFile(claudeText, claudeMcpEntry(root))}`)
  const rule = await exists(path.join(repoRoot, '.cursor/rules/branch-review.mdc'))
  const command = await exists(path.join(repoRoot, '.claude/commands/apply-branch-review.md'))
  lines.push(`rule      .cursor/rules/branch-review.mdc ${rule ? 'present' : 'missing'}`)
  lines.push(
    `command   .claude/commands/apply-branch-review.md ${command ? 'present' : 'missing'}`,
  )
  return { root: repoRoot, lines }
}

/** Checks what branch-review needs on this machine, and the wiring for one repository. */
export async function runDoctor(repo: string, root: string = appRoot()): Promise<DoctorReport> {
  const checks: Check[] = []

  const nodeMajor = Number(process.versions.node.split('.')[0])
  checks.push({
    name: 'node',
    ok: nodeMajor >= MIN_NODE_MAJOR,
    detail: `v${process.versions.node}`,
    hint: nodeMajor >= MIN_NODE_MAJOR ? undefined : `Node ${MIN_NODE_MAJOR} or newer is required.`,
  })

  const git = await gitVersion()
  checks.push({
    name: 'git',
    ok: git !== null,
    detail: git ?? 'not found',
    hint: git === null ? 'Install git and make sure it is on your PATH.' : undefined,
  })

  const drivers = await detectDrivers({ refresh: true })
  const repoInfo = await describeRepo(repo, root)
  const healthy = checks.every((check) => check.ok)
  return { checks, drivers, repo: repoInfo, healthy }
}

/** Plain text for the terminal. */
export function formatDoctor(report: DoctorReport): string {
  const lines: string[] = ['branch-review doctor', '']

  for (const check of report.checks) {
    lines.push(`${check.ok ? 'ok  ' : 'FAIL'}  ${check.name.padEnd(14)} ${check.detail}`)
    if (check.hint) lines.push(`      ${check.hint}`)
  }

  lines.push('', 'Agents that can apply comments for you:')
  for (const status of report.drivers.drivers) {
    const mark = status.installed && status.signedIn !== false ? 'ok  ' : 'warn'
    const version = status.version ? ` (${status.version})` : ''
    lines.push(`${mark}  ${status.summary}${version}`)
    if (status.hint) lines.push(`      ${status.hint}`)
  }
  const suggested = report.drivers.suggested
  lines.push(
    suggested === 'mcp'
      ? 'No agent CLI is ready, so sent comments wait for your own agent over MCP.'
      : `Without a saved choice, the server uses: ${suggested}`,
  )

  if (report.repo) {
    lines.push('', `Repository: ${report.repo.root}`)
    for (const line of report.repo.lines) lines.push(`  ${line}`)
  } else {
    lines.push('', 'Not inside a git repository. Pass a path to check one: branch-review doctor <repo>')
  }

  return `${lines.join('\n')}\n`
}

/** Plain text for the terminal. */
export function formatInit(report: InitReport): string {
  const lines = [`branch-review init  ${report.repoRoot}`, '', ...report.lines, '']
  lines.push(
    'Next:',
    '  Cursor       restart Cursor, then approve the "branch-review" server in Settings > MCP',
    '  Claude Code  start claude in this repo and approve the project MCP server when asked',
    '               then run /apply-branch-review to work through sent comments',
    '',
    'You do not need MCP if you let the server apply comments with a CLI.',
    'Run `branch-review doctor` to see which CLI is ready.',
  )
  return `${lines.join('\n')}\n`
}
