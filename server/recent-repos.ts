import { access, mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const MAX_RECENT = 20

/** Where the recent repo list lives. Survives app updates (not inside the git cache). */
function stateFile(): string {
  const dir =
    process.env.BRANCH_REVIEW_STATE_DIR ?? path.join(os.homedir(), '.branch-review')
  return path.join(dir, 'recent-repos.json')
}

let recent: string[] | null = null

async function load(): Promise<string[]> {
  if (recent) return recent
  try {
    const parsed: unknown = JSON.parse(await readFile(stateFile(), 'utf8'))
    const list = Array.isArray(parsed) ? parsed : []
    recent = list.filter((p): p is string => typeof p === 'string')
  } catch {
    recent = []
  }
  return recent
}

/** Repo paths used before, newest first. Skips paths that no longer exist. */
export async function listRecentRepoPaths(): Promise<string[]> {
  const list = await load()
  const existing: string[] = []
  for (const repoPath of list) {
    try {
      await access(path.join(repoPath, '.git'))
      existing.push(repoPath)
    } catch {
      /* repo was moved or deleted */
    }
  }
  return existing
}

/** Moves `repoPath` to the front of the recent list and saves it. */
export async function recordRecentRepo(repoPath: string): Promise<void> {
  const list = await load()
  if (list[0] === repoPath) return
  recent = [repoPath, ...list.filter((p) => p !== repoPath)].slice(0, MAX_RECENT)
  const file = stateFile()
  try {
    await mkdir(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.tmp`
    await writeFile(tmp, `${JSON.stringify(recent, null, 2)}\n`)
    await rename(tmp, file)
  } catch {
    /* the list is a convenience: ignore write failures */
  }
}
