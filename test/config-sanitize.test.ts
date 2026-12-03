import assert from 'node:assert/strict'
import { readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, test } from 'node:test'
import { isConfigReady, readConfig, writeConfig } from '../server/review-store.js'
import { createFixtureRepo, git } from './helpers.js'

describe('config sanitize', () => {
  test('writeConfig stamps tip SHAs for rename healing', async () => {
    const fixture = await createFixtureRepo()
    try {
      const config = await writeConfig(fixture.repoPath, {
        baseBranch: 'main',
        reviewBranch: 'feat/sum',
      })
      assert.equal(config.reviewBranch, 'feat/sum')

      const configFile = path.join(fixture.repoPath, '.branch-review', 'config.json')
      const raw = JSON.parse(await readFile(configFile, 'utf8')) as {
        reviewTipSha?: string
        baseTipSha?: string
      }
      assert.equal(raw.reviewTipSha, fixture.reviewSha)
      assert.ok(raw.baseTipSha)
    } finally {
      await fixture.cleanup()
    }
  })

  test('missing review branch is cleared from disk', async () => {
    const fixture = await createFixtureRepo()
    try {
      await writeConfig(fixture.repoPath, {
        baseBranch: 'main',
        reviewBranch: 'feat/sum',
      })
      const configFile = path.join(fixture.repoPath, '.branch-review', 'config.json')
      const raw = JSON.parse(await readFile(configFile, 'utf8')) as Record<string, unknown>
      raw.reviewBranch = 'feat/gone'
      delete raw.reviewTipSha
      await writeFile(configFile, `${JSON.stringify(raw, null, 2)}\n`, 'utf8')

      const config = await readConfig(fixture.repoPath)
      assert.ok(config)
      assert.equal(config.reviewBranch, undefined)
      assert.equal(isConfigReady(config), false)

      const onDisk = JSON.parse(await readFile(configFile, 'utf8')) as {
        reviewBranch?: string
      }
      assert.equal(onDisk.reviewBranch, undefined)
    } finally {
      await fixture.cleanup()
    }
  })

  test('renamed review branch heals from reviewTipSha', async () => {
    const fixture = await createFixtureRepo()
    try {
      await writeConfig(fixture.repoPath, {
        baseBranch: 'main',
        reviewBranch: 'feat/sum',
      })
      await git(fixture.repoPath, ['branch', '-m', 'feat/sum', 'feat/sum-renamed'])

      const config = await readConfig(fixture.repoPath)
      assert.ok(config)
      assert.equal(config.reviewBranch, 'feat/sum-renamed')
      assert.equal(isConfigReady(config), true)

      const configFile = path.join(fixture.repoPath, '.branch-review', 'config.json')
      const onDisk = JSON.parse(await readFile(configFile, 'utf8')) as {
        reviewBranch?: string
        reviewTipSha?: string
      }
      assert.equal(onDisk.reviewBranch, 'feat/sum-renamed')
      assert.equal(onDisk.reviewTipSha, fixture.reviewSha)
    } finally {
      await fixture.cleanup()
    }
  })
})
