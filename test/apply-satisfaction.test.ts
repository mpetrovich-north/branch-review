import assert from 'node:assert/strict'
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { commentChangeAlreadyApplied } from '../server/apply/apply-satisfaction.js'
import type { Comment } from '../server/schema.js'

test('commentChangeAlreadyApplied is true when a fold-removal snippet is absent', async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'branch-review-sat-'))
  const rel = 'pkg/example.py'
  const filePath = path.join(root, rel)
  await mkdir(path.dirname(filePath), { recursive: true })
  await writeFile(
    filePath,
    'class Example:\n    name: str\n',
    'utf8',
  )

  const comment: Comment = {
    id: '01TEST',
    kind: 'line',
    commitSha: 'abc',
    path: rel,
    line: 3,
    lineType: 'removed',
    snippet: '    owner_id: str',
    body: 'fold into the original commit',
    createdAt: '2026-01-01T00:00:00.000Z',
  }

  const applied = await commentChangeAlreadyApplied(root, comment)
  assert.equal(applied, true)
})