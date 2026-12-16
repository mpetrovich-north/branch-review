import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { access, realpath } from 'node:fs/promises'
import { createServer } from 'node:net'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'node:test'
import { createFakeBin, createFixtureRepo, type Fixture } from './helpers.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

describe('turning auto apply off through the server', () => {
  test('when auto apply is turned off during a countdown then the comment is never sent to the agent', async () => {
    const fixture = await createFixtureRepo()
    const bin = await createFakeBin({ 'cursor-agent': 'touch "$MARKER"\necho done' })
    const marker = path.join(bin.dir, 'agent-ran')
    const server = await startServer(fixture, bin.dir, marker)
    try {
      await putConfig(server, { autoApply: true, autoApplyDelaySeconds: 2 })
      await postComment(server, fixture)
      await sleep(500)

      await putConfig(server, { autoApply: false, autoApplyDelaySeconds: 2 })
      await sleep(3500)

      const comments = await getComments(server)
      assert.equal(comments.length, 1)
      assert.equal(comments[0]?.dispatched, undefined)
      assert.equal(comments[0]?.autoApplyDueAt, undefined)
      assert.equal(await fileExists(marker), false)
    } finally {
      server.child.kill()
      await bin.cleanup()
      await fixture.cleanup()
    }
  })
})

type Server = { child: ChildProcess; port: number; repoPath: string }

async function startServer(fixture: Fixture, binDir: string, marker: string): Promise<Server> {
  const port = await findFreePort()
  const repoPath = await realpath(fixture.repoPath)
  const child = spawn(
    process.execPath,
    [path.join(REPO_ROOT, 'node_modules/tsx/dist/cli.mjs'), path.join(REPO_ROOT, 'server/index.ts'), repoPath],
    {
      cwd: REPO_ROOT,
      env: {
        ...process.env,
        PORT: String(port),
        PATH: `${binDir}:${process.env.PATH}`,
        MARKER: marker,
        GIT_AUTHOR_NAME: 'Fixture',
        GIT_AUTHOR_EMAIL: 'fixture@example.com',
        GIT_COMMITTER_NAME: 'Fixture',
        GIT_COMMITTER_EMAIL: 'fixture@example.com',
      },
      stdio: 'pipe',
    },
  )
  await waitForListening(child)
  return { child, port, repoPath }
}

async function waitForListening(child: ChildProcess): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('server did not start')), 20000)
    child.stdout?.on('data', (chunk: Buffer) => {
      if (chunk.toString().includes('listening')) {
        clearTimeout(timer)
        resolve()
      }
    })
    child.once('exit', () => reject(new Error('server exited early')))
  })
}

async function putConfig(
  server: Server,
  config: { autoApply: boolean; autoApplyDelaySeconds: number },
): Promise<void> {
  const body = {
    baseBranch: 'main',
    reviewBranch: 'feat/sum',
    autoApplyDriver: 'cursor',
    ...config,
  }
  const response = await send(server, 'PUT', '/api/config', body)
  assert.equal(response.status, 200, await response.clone().text())
}

async function postComment(server: Server, fixture: Fixture): Promise<void> {
  const body = {
    kind: 'line',
    commitSha: fixture.reviewSha,
    path: 'calc.js',
    line: 4,
    lineType: 'added',
    body: 'Rename sum to total',
  }
  const response = await send(server, 'POST', '/api/comments', body)
  assert.equal(response.status, 201)
}

async function getComments(server: Server): Promise<Record<string, unknown>[]> {
  const response = await send(server, 'GET', '/api/comments')
  const file = (await response.json()) as { comments: Record<string, unknown>[] }
  return file.comments
}

function send(server: Server, method: string, route: string, body?: unknown): Promise<Response> {
  return fetch(`http://localhost:${server.port}${route}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-repo-path': server.repoPath },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

function findFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address()
      const port = typeof address === 'object' && address ? address.port : 0
      probe.close(() => resolve(port))
    })
  })
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

async function fileExists(file: string): Promise<boolean> {
  try {
    await access(file)
    return true
  } catch {
    return false
  }
}
