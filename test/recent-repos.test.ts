import assert from 'node:assert/strict'
import { mkdir, mkdtemp } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'

describe('recent repos', () => {
  it('lists recorded repos newest first and skips deleted ones', async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'br-recent-'))
    process.env.BRANCH_REVIEW_STATE_DIR = path.join(tmp, 'state')
    const repoA = path.join(tmp, 'a')
    const repoB = path.join(tmp, 'b')
    const repoGone = path.join(tmp, 'gone')
    await mkdir(path.join(repoA, '.git'), { recursive: true })
    await mkdir(path.join(repoB, '.git'), { recursive: true })

    const { listRecentRepoPaths, recordRecentRepo } = await import('../server/recent-repos.js')
    await recordRecentRepo(repoGone)
    await recordRecentRepo(repoA)
    await recordRecentRepo(repoB)
    await recordRecentRepo(repoA)

    const listed = await listRecentRepoPaths()
    assert.deepEqual(listed, [repoA, repoB])
  })

  it('includes recent repos outside the scan roots in the repo list', async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), 'br-list-'))
    const outside = path.join(tmp, 'outside')
    await mkdir(path.join(outside, '.git'), { recursive: true })
    const root = path.join(tmp, 'root')
    await mkdir(path.join(root, 'inside', '.git'), { recursive: true })

    const { listRepos } = await import('../server/repos.js')
    const repos = await listRepos([root], [outside])
    const names = repos.map((r) => r.name)
    assert.deepEqual(names, ['inside', 'outside'])
  })
})
