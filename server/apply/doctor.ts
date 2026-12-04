import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import {
  agentEnv,
  DRIVER_COMMANDS,
  DRIVER_INSTALL_HINTS,
  DRIVER_LABELS,
  HEADLESS_DRIVERS,
  isMissingExecutable,
  type ApplyDriver,
  type HeadlessDriver,
} from './driver.js'

const execFileAsync = promisify(execFile)

const PROBE_TIMEOUT_MS = 8_000
const CACHE_TTL_MS = 30_000

export type DriverStatus = {
  driver: HeadlessDriver
  label: string
  installed: boolean
  /** Executable that answered, for example `agent`. */
  command: string | null
  version: string | null
  /** `null` when the CLI offers no cheap way to check. */
  signedIn: boolean | null
  /** One line a person can read. */
  summary: string
  /** What to do next, or `null` when nothing is needed. */
  hint: string | null
}

export type DriversReport = {
  drivers: DriverStatus[]
  /**
   * Driver to use when the config does not name one: the first ready CLI, else
   * the first installed CLI, else `cursor` (a run then fails with install steps).
   */
  suggested: ApplyDriver
}

type Probe = { command: string; version: string }

async function probeVersion(driver: HeadlessDriver, env: NodeJS.ProcessEnv): Promise<Probe | null> {
  for (const command of DRIVER_COMMANDS[driver]) {
    try {
      const { stdout } = await execFileAsync(command, ['--version'], {
        env,
        timeout: PROBE_TIMEOUT_MS,
      })
      return { command, version: stdout.trim().split('\n')[0] ?? '' }
    } catch (error) {
      if (isMissingExecutable(error)) {
        continue
      }
      // The file exists but `--version` failed. Treat it as installed.
      return { command, version: '' }
    }
  }
  return null
}

/** Cursor Agent has `agent status`. Claude Code has no check that is cheap and stable. */
async function probeSignedIn(
  driver: HeadlessDriver,
  command: string,
  env: NodeJS.ProcessEnv,
): Promise<boolean | null> {
  if (driver !== 'cursor') {
    return null
  }
  try {
    const { stdout } = await execFileAsync(command, ['status'], {
      env,
      timeout: PROBE_TIMEOUT_MS,
    })
    return /logged in/i.test(stdout)
  } catch {
    return false
  }
}

async function inspectDriver(
  driver: HeadlessDriver,
  env: NodeJS.ProcessEnv,
): Promise<DriverStatus> {
  const label = DRIVER_LABELS[driver]
  const probe = await probeVersion(driver, env)
  if (!probe) {
    return {
      driver,
      label,
      installed: false,
      command: null,
      version: null,
      signedIn: null,
      summary: `${label} CLI not found`,
      hint: DRIVER_INSTALL_HINTS[driver],
    }
  }

  const signedIn = await probeSignedIn(driver, probe.command, env)
  const version = probe.version || null
  if (signedIn === false) {
    return {
      driver,
      label,
      installed: true,
      command: probe.command,
      version,
      signedIn,
      summary: `${label} CLI found but not signed in`,
      hint: 'Run `agent login` in a terminal.',
    }
  }

  const tail = signedIn === true ? 'signed in' : 'sign-in not checked'
  return {
    driver,
    label,
    installed: true,
    command: probe.command,
    version,
    signedIn,
    summary: `${label} CLI ready, ${tail}`,
    hint: null,
  }
}

let cache: { at: number; report: DriversReport } | null = null

/**
 * Looks for the agent CLIs the server can drive. Results are cached for 30 seconds.
 * Passing `env` (tests do, with a fake `PATH`) skips the cache.
 */
export async function detectDrivers(
  options: { refresh?: boolean; env?: NodeJS.ProcessEnv } = {},
): Promise<DriversReport> {
  const now = Date.now()
  const useCache = options.env === undefined
  if (useCache && !options.refresh && cache && now - cache.at < CACHE_TTL_MS) {
    return cache.report
  }

  const env = options.env ?? agentEnv()
  const drivers = await Promise.all(HEADLESS_DRIVERS.map((driver) => inspectDriver(driver, env)))
  const firstReady = drivers.find((status) => status.installed && status.signedIn !== false)
  const firstInstalled = drivers.find((status) => status.installed)
  const suggested: ApplyDriver = firstReady?.driver ?? firstInstalled?.driver ?? 'cursor'

  const report = { drivers, suggested }
  if (useCache) {
    cache = { at: now, report }
  }
  return report
}

/** The driver to run: the one the config names, else the suggested one. */
export async function resolveApplyDriver(
  configured: ApplyDriver | undefined,
): Promise<ApplyDriver> {
  if (configured) {
    return configured
  }
  const report = await detectDrivers()
  return report.suggested
}
