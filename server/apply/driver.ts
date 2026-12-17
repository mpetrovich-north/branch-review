import { execFile } from 'node:child_process'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

/**
 * Who applies review comments.
 *
 * - `cursor`: the server runs the Cursor Agent CLI in an isolated worktree.
 * - `claude`: the server runs the Claude Code CLI in an isolated worktree.
 */
export type ApplyDriver = 'cursor' | 'claude'

/** Kept as an alias. Every driver is one the server runs itself. */
export type HeadlessDriver = ApplyDriver

/**
 * `edit` may change files but must not touch git history (used by the sparkle
 * and auto-apply). `ask` must stay read-only (used for questions). `history`
 * may also run git commands that rewrite history (used only by Apply comments).
 */
export type ApplyMode = 'edit' | 'ask' | 'history'

export const HEADLESS_DRIVERS: readonly HeadlessDriver[] = ['cursor', 'claude']

export const DRIVER_LABELS: Record<ApplyDriver, string> = {
  cursor: 'Cursor Agent',
  claude: 'Claude Code',
}

/** How to install and sign in, shown wherever a driver is missing. */
export const DRIVER_INSTALL_HINTS: Record<HeadlessDriver, string> = {
  cursor:
    'Install the Cursor Agent CLI with `curl https://cursor.com/install -fsS | bash`, then run `agent login`.',
  claude:
    'Install Claude Code with `npm install -g @anthropic-ai/claude-code`, then run `claude` once in a terminal to sign in.',
}

const DRIVER_LOGIN_HINTS: Record<HeadlessDriver, string> = {
  cursor: 'Run `agent login` in a terminal.',
  claude: 'Run `claude` once in a terminal to sign in.',
}

/** Executable names to try, in order. The first one that exists wins. */
export const DRIVER_COMMANDS: Record<HeadlessDriver, readonly string[]> = {
  cursor: ['cursor-agent', 'agent'],
  claude: ['claude'],
}

const RUN_TIMEOUT_MS = 600_000
/** Apply comments may rebase many commits, so it gets more time. */
const HISTORY_TIMEOUT_MS = 1_800_000

function timeoutFor(mode: ApplyMode): number {
  return mode === 'history' ? HISTORY_TIMEOUT_MS : RUN_TIMEOUT_MS
}

/** Claude Code tools for `history` mode: file edits plus git, nothing else that runs code. */
const CLAUDE_HISTORY_TOOLS = 'Bash(git:*),Read,Edit,Write,Glob,Grep'

const MAX_BUFFER = 16 * 1024 * 1024

export type DriverInvocation = {
  args: string[]
}

/**
 * Builds the CLI arguments for one headless run.
 *
 * A headless run cannot ask for permission, so `edit` has to grant it up front.
 * The server only ever runs this inside its own worktree, never in your checkout.
 */
export function buildDriverInvocation(
  driver: HeadlessDriver,
  mode: ApplyMode,
  prompt: string,
  model?: string,
): DriverInvocation {
  const trimmedModel = model?.trim()
  const modelArgs = trimmedModel ? ['--model', trimmedModel] : []

  if (driver === 'claude') {
    // Without a permission mode, `claude -p` cannot write files. `acceptEdits`
    // allows file edits only. Shell commands stay blocked. `ask` keeps the
    // default mode, which allows reads and denies writes. `history` also allows
    // git commands, so the agent can rebase and commit.
    const args: string[] = []
    if (mode === 'history') {
      // Placed before `-p` because the option takes a list and would swallow the prompt.
      args.push(`--allowedTools=${CLAUDE_HISTORY_TOOLS}`)
    }
    args.push(...modelArgs, '-p', prompt, '--output-format', 'text')
    if (mode === 'edit' || mode === 'history') {
      args.push('--permission-mode', 'acceptEdits')
    }
    return { args }
  }

  const args = ['-p', '--trust', ...modelArgs]
  if (mode === 'edit' || mode === 'history') {
    args.push('--force')
  } else {
    args.push('--mode', 'ask')
  }
  args.push(prompt, '--output-format', 'text')
  return { args }
}

/** Directories where agent CLIs usually live but a server process may not search. */
function extraSearchDirs(): string[] {
  const home = process.env.HOME ?? os.homedir()
  return [
    path.join(home, '.local', 'bin'),
    path.join(home, '.claude', 'local'),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ]
}

/** `PATH` plus the usual agent CLI install directories. */
export function agentEnv(
  base: NodeJS.ProcessEnv = process.env,
  extraDirs: string[] = extraSearchDirs(),
): NodeJS.ProcessEnv {
  const existing = (base.PATH ?? '').split(path.delimiter).filter(Boolean)
  const missing = extraDirs.filter((dir) => !existing.includes(dir))
  return { ...base, PATH: [...existing, ...missing].join(path.delimiter) }
}

export function isMissingExecutable(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'code' in error &&
    (error as { code?: unknown }).code === 'ENOENT'
  )
}

/** The CLI for this driver is not installed. */
export class DriverUnavailableError extends Error {
  readonly driver: HeadlessDriver

  constructor(driver: HeadlessDriver) {
    super(`${DRIVER_LABELS[driver]} CLI was not found. ${DRIVER_INSTALL_HINTS[driver]}`)
    this.name = 'DriverUnavailableError'
    this.driver = driver
  }
}

const AUTH_PATTERN = /log ?in|sign ?in|auth|unauthori[sz]ed|api key|credential|not logged/i

type ExecFailure = {
  message?: string
  stderr?: string
  stdout?: string
  killed?: boolean
  signal?: string | null
}

function describeFailure(driver: HeadlessDriver, error: unknown, mode: ApplyMode): Error {
  const failure = (error ?? {}) as ExecFailure
  const label = DRIVER_LABELS[driver]
  if (failure.killed === true) {
    return new Error(
      `${label} did not finish within ${timeoutFor(mode) / 60_000} minutes and was stopped. Try a smaller request.`,
    )
  }
  const detail = (failure.stderr?.trim() || failure.stdout?.trim() || failure.message || '').trim()
  const lines = [`${label} exited with an error.`]
  if (detail) {
    lines.push(detail)
  }
  if (AUTH_PATTERN.test(detail)) {
    lines.push(DRIVER_LOGIN_HINTS[driver])
  }
  return new Error(lines.join('\n'))
}

/**
 * Runs a custom command in place of a built-in driver.
 *
 * The prompt goes to stdin and to `BRANCH_REVIEW_PROMPT`. It is never placed on
 * the command line, because a comment can hold shell syntax.
 */
async function runOverride(
  command: string,
  mode: ApplyMode,
  cwd: string,
  prompt: string,
  env: NodeJS.ProcessEnv,
): Promise<string> {
  const running = execFileAsync('/bin/sh', ['-c', command], {
    cwd,
    maxBuffer: MAX_BUFFER,
    timeout: timeoutFor(mode),
    env: {
      ...env,
      BRANCH_REVIEW_PROMPT: prompt,
      BRANCH_REVIEW_MODE: mode,
    },
  })
  running.child.stdin?.end(prompt)
  const { stdout } = await running
  return stdout
}

/**
 * Runs a headless agent in `cwd` with the given prompt.
 *
 * Set `BRANCH_REVIEW_APPLY_CMD` to use another agent. That command receives the
 * prompt on stdin and in `BRANCH_REVIEW_PROMPT`. `BRANCH_REVIEW_MODE` is `edit`,
 * `ask` or `history`.
 *
 * `env` is the full environment for the child process. Tests pass a fake `PATH`.
 */
export async function runApplyDriver(
  driver: HeadlessDriver,
  cwd: string,
  prompt: string,
  mode: ApplyMode = 'edit',
  env: NodeJS.ProcessEnv = agentEnv(),
  model?: string,
): Promise<string> {
  const override = env.BRANCH_REVIEW_APPLY_CMD?.trim()
  if (override) {
    return runOverride(override, mode, cwd, prompt, env)
  }

  const { args } = buildDriverInvocation(driver, mode, prompt, model)

  for (const command of DRIVER_COMMANDS[driver]) {
    try {
      const { stdout } = await execFileAsync(command, args, {
        cwd,
        maxBuffer: MAX_BUFFER,
        timeout: timeoutFor(mode),
        env,
      })
      return stdout
    } catch (error) {
      // Only a missing executable moves on to the next name. A real failure
      // (not signed in, a crash) is reported as it is, not hidden.
      if (isMissingExecutable(error)) {
        continue
      }
      throw describeFailure(driver, error, mode)
    }
  }

  throw new DriverUnavailableError(driver)
}
