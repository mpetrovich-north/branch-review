import assert from 'node:assert/strict'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { describe, test } from 'node:test'
import {
  appRoot,
  claudeMcpEntry,
  cursorMcpEntry,
  initRepo,
  mergeMcpConfig,
} from '../server/setup.js'
import { createFixtureRepo } from './helpers.js'

const ROOT = '/opt/branch-review'

describe('mergeMcpConfig', () => {
  test('when there is no file then it creates one holding the entry', () => {
    const entry = claudeMcpEntry(ROOT)
    const outcome = mergeMcpConfig(null, entry, false)
    assert.equal(outcome.kind, 'created')
    const parsed = JSON.parse(outcome.text ?? '{}') as { mcpServers: Record<string, unknown> }
    assert.deepEqual(parsed.mcpServers['branch-review'], entry)
  })

  test('when other servers exist then they are kept', () => {
    const existing = JSON.stringify({ mcpServers: { other: { command: 'x' } }, extra: true })
    const outcome = mergeMcpConfig(existing, claudeMcpEntry(ROOT), false)
    assert.equal(outcome.kind, 'updated')
    const parsed = JSON.parse(outcome.text ?? '{}') as {
      mcpServers: Record<string, unknown>
      extra: boolean
    }
    assert.deepEqual(parsed.mcpServers['other'], { command: 'x' })
    assert.equal(parsed.extra, true)
  })

  test('when the same entry exists then nothing changes', () => {
    const existing = JSON.stringify({ mcpServers: { 'branch-review': claudeMcpEntry(ROOT) } })
    const outcome = mergeMcpConfig(existing, claudeMcpEntry(ROOT), false)
    assert.equal(outcome.kind, 'unchanged')
  })

  test('when a different entry exists then it conflicts unless force is set', () => {
    const existing = JSON.stringify({ mcpServers: { 'branch-review': { command: 'old' } } })
    const withoutForce = mergeMcpConfig(existing, claudeMcpEntry(ROOT), false)
    const withForce = mergeMcpConfig(existing, claudeMcpEntry(ROOT), true)
    assert.equal(withoutForce.kind, 'conflict')
    assert.equal(withForce.kind, 'updated')
  })

  test('when the file is not valid json then it is reported and left alone', () => {
    const outcome = mergeMcpConfig('{ not json', claudeMcpEntry(ROOT), true)
    assert.equal(outcome.kind, 'unreadable')
    assert.equal(outcome.text, null)
  })
})

describe('cursorMcpEntry', () => {
  test('when built then it pins the repo to the workspace folder', () => {
    const entry = cursorMcpEntry(ROOT)
    assert.deepEqual(entry['env'], { BRANCH_REVIEW_REPO: '${workspaceFolder}' })
    assert.deepEqual(entry['args'], ['/opt/branch-review/bin/branch-review-mcp.js'])
  })
})

describe('initRepo', () => {
  const FILES = [
    '.cursor/mcp.json',
    '.cursor/rules/branch-review.mdc',
    '.mcp.json',
    '.claude/commands/apply-branch-review.md',
  ]

  test('when run in a fresh repo then it writes the cursor and claude files and ignores the machine-specific ones', async () => {
    const fixture = await createFixtureRepo()
    try {
      const report = await initRepo(fixture.repoPath, { root: appRoot() })
      assert.equal(report.needsAttention, false)

      for (const relative of FILES) {
        const text = await readFile(path.join(fixture.repoPath, relative), 'utf8')
        assert.ok(text.length > 0, `${relative} should not be empty`)
      }

      const claudeText = await readFile(path.join(fixture.repoPath, '.mcp.json'), 'utf8')
      const claude = JSON.parse(claudeText) as { mcpServers: Record<string, { args: string[] }> }
      const binPath = claude.mcpServers['branch-review']?.args[0] ?? ''
      assert.ok(binPath.endsWith('bin/branch-review-mcp.js'))

      const exclude = await readFile(
        path.join(fixture.repoPath, '.git', 'info', 'exclude'),
        'utf8',
      )
      const excludedLines = exclude.split('\n')
      assert.ok(excludedLines.includes('.cursor/mcp.json'))
      assert.ok(excludedLines.includes('.mcp.json'))
    } finally {
      await fixture.cleanup()
    }
  })

  test('when run twice then the second run changes nothing and needs no attention', async () => {
    const fixture = await createFixtureRepo()
    try {
      await initRepo(fixture.repoPath, { root: appRoot() })
      const before = await readFile(path.join(fixture.repoPath, '.mcp.json'), 'utf8')
      const second = await initRepo(fixture.repoPath, { root: appRoot() })
      const after = await readFile(path.join(fixture.repoPath, '.mcp.json'), 'utf8')
      const changed = second.lines.filter((line) => /^(created|updated)/.test(line))
      assert.equal(second.needsAttention, false)
      assert.deepEqual(changed, [])
      assert.equal(after, before)
    } finally {
      await fixture.cleanup()
    }
  })

  test('when cursor already has another server then init keeps it', async () => {
    const fixture = await createFixtureRepo()
    try {
      const cursorDir = path.join(fixture.repoPath, '.cursor')
      await mkdir(cursorDir, { recursive: true })
      await writeFile(
        path.join(cursorDir, 'mcp.json'),
        JSON.stringify({ mcpServers: { linear: { url: 'https://example.com/mcp' } } }),
        'utf8',
      )
      await initRepo(fixture.repoPath, { root: appRoot() })
      const text = await readFile(path.join(cursorDir, 'mcp.json'), 'utf8')
      const parsed = JSON.parse(text) as { mcpServers: Record<string, unknown> }
      const names = Object.keys(parsed.mcpServers).sort()
      assert.deepEqual(names, ['branch-review', 'linear'])
    } finally {
      await fixture.cleanup()
    }
  })

  test('when a differing rule file exists then it is kept and init asks for attention', async () => {
    const fixture = await createFixtureRepo()
    try {
      const rulesDir = path.join(fixture.repoPath, '.cursor', 'rules')
      await mkdir(rulesDir, { recursive: true })
      const rule = path.join(rulesDir, 'branch-review.mdc')
      await writeFile(rule, 'my own rule\n', 'utf8')
      const report = await initRepo(fixture.repoPath, { root: appRoot() })
      const kept = await readFile(rule, 'utf8')
      assert.equal(kept, 'my own rule\n')
      assert.equal(report.needsAttention, true)
    } finally {
      await fixture.cleanup()
    }
  })
})
