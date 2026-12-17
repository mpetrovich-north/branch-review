import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, it } from 'node:test'
import {
  buildFixupRebaseTodo,
  buildShaRemapAfterFold,
  decideApplyOrder,
  isFoldableFixCommit,
  isGitFixupCommit,
  isReviewFixCommit,
  partitionFixPathsByTarget,
  pruneResolvedCommentsAfterHistoryRewrite,
  remapCommentsFileAfterFold,
  resolveReviewFixTargets,
  splitFixupsForFold,
} from '../server/apply/cleanup-commits.js'
import type { Comment, CommentsFile } from '../server/schema.js'
import type { CommitSummary } from '../server/git.js'
import { git } from './helpers.js'

function commit(sha: string, subject: string, body = ''): CommitSummary {
  return {
    sha,
    shortSha: sha.slice(0, 7),
    subject,
    body,
    authorName: 'a',
    authorEmail: 'a@example.com',
    authoredAt: '2024-01-01T00:00:00Z',
    isMerge: false,
    stats: { added: 0, removed: 0 },
    fileCount: 0,
  }
}

describe('cleanup commits', () => {
  it('isReviewFixCommit matches subject and trailer', () => {
    assert.equal(isReviewFixCommit(commit('a', 'fix(review): tweak tests')), true)
    assert.equal(
      isReviewFixCommit(commit('b', 'other', 'Applies review comment 01ABC')),
      true,
    )
    assert.equal(isReviewFixCommit(commit('c', 'feat: add thing')), false)
  })

  it('resolveReviewFixTargets maps fix to comment commitSha', () => {
    const commits = [
      commit('111', 'feat one'),
      commit('222', 'feat two'),
      commit('333', 'fix(review): two', 'Applies review comment C1'),
    ]
    const fixes = [commits[2]!]
    const comments: Comment[] = [
      {
        id: 'C1',
        kind: 'line',
        commitSha: '222',
        path: 'a.ts',
        line: 1,
        lineType: 'added',
        body: 'fix',
        createdAt: '2024-01-01T00:00:00Z',
      },
    ]
    const targets = resolveReviewFixTargets(commits, fixes, comments)
    assert.equal(targets.get('333'), '222')
  })

  it('resolveReviewFixTargets walks through a fix that targets another fix', () => {
    const commits = [
      commit('111', 'feat one'),
      commit('222', 'fix(review): first', 'Applies review comment C1'),
      commit('333', 'fix(review): second', 'Applies review comment C2'),
    ]
    const fixes = [commits[1]!, commits[2]!]
    const comments: Comment[] = [
      {
        id: 'C1',
        kind: 'line',
        commitSha: '111',
        path: 'a.ts',
        line: 1,
        lineType: 'added',
        body: 'first',
        createdAt: '2024-01-01T00:00:00Z',
      },
      {
        id: 'C2',
        kind: 'line',
        commitSha: '222',
        path: 'a.ts',
        line: 2,
        lineType: 'added',
        body: 'second',
        createdAt: '2024-01-01T00:00:00Z',
      },
    ]
    const targets = resolveReviewFixTargets(commits, fixes, comments)
    assert.equal(targets.get('222'), '111')
    assert.equal(targets.get('333'), '111')
  })

  it('buildFixupRebaseTodo uses reword when a commit has a message edit', () => {
    const commits = [commit('111', 'one'), commit('222', 'two')]
    const { lines, rewordMessages } = buildFixupRebaseTodo(commits, new Set(), new Map(), {
      '222': { subject: 'two (edited)' },
    })
    assert.deepEqual(lines, ['pick 111 one', 'reword 222 two'])
    assert.equal(rewordMessages.length, 1)
    assert.equal(JSON.parse(rewordMessages[0]!), 'two (edited)')
  })

  it('buildFixupRebaseTodo interleaves fixups after targets', () => {
    const commits = [
      commit('111', 'one'),
      commit('222', 'two'),
      commit('333', 'fix(review): two', 'Applies review comment C1'),
    ]
    const fixShas = new Set(['333'])
    const targets = new Map([['333', '222']])
    const { lines } = buildFixupRebaseTodo(commits, fixShas, targets)
    assert.deepEqual(lines, [
      'pick 111 one',
      'pick 222 two',
      'fixup 333 fix(review): two',
    ])
  })

  it('buildFixupRebaseTodo keeps original fixes out of pick when fixups are split parts', () => {
    const commits = [
      commit('111', 'one'),
      commit('222', 'two'),
      commit('333', 'fix(review): rename', 'Applies review comment C1'),
    ]
    const skipPick = new Set(['333'])
    const targets = new Map([
      ['aaa', '111'],
      ['bbb', '222'],
    ])
    const subjects = new Map([
      ['aaa', 'fix(review): rename'],
      ['bbb', 'fix(review): rename'],
    ])
    const { lines } = buildFixupRebaseTodo(commits, skipPick, targets, {}, subjects)
    assert.deepEqual(lines, [
      'pick 111 one',
      'fixup aaa fix(review): rename',
      'pick 222 two',
      'fixup bbb fix(review): rename',
    ])
  })

  it('resolvePathFoldTarget does not fold before a later feature commit that touches the same path', async () => {
    const repoPath = await mkdtemp(path.join(tmpdir(), 'branch-review-last-touch-'))
    try {
      await git(repoPath, ['init', '--quiet', '--initial-branch=main'])
      await writeFile(path.join(repoPath, 'view.ts'), 'export const settings = { a: 1 }\n', 'utf8')
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'base'])

      await git(repoPath, ['checkout', '--quiet', '-b', 'feat'])
      await writeFile(path.join(repoPath, 'view.ts'), 'export const settings = { a: 1, b: 2 }\n', 'utf8')
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'add b'])
      const commit1 = (await git(repoPath, ['rev-parse', 'HEAD'])).trim()

      await writeFile(path.join(repoPath, 'view.ts'), 'export const settings = { a: 1, b: 2, c: 3 }\n', 'utf8')
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'add c'])
      const commit2 = (await git(repoPath, ['rev-parse', 'HEAD'])).trim()

      await writeFile(
        path.join(repoPath, 'view.ts'),
        'export const settings = { a: 1, b: 2, c: 3, required: true }\n',
        'utf8',
      )
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'fix(review): make required'])
      const fixSha = (await git(repoPath, ['rev-parse', 'HEAD'])).trim()

      const commits = [
        commit(commit1, 'add b'),
        commit(commit2, 'add c'),
        commit(fixSha, 'fix(review): make required', 'Applies review comment C1'),
      ]
      const groups = await partitionFixPathsByTarget(
        repoPath,
        commits,
        new Set([fixSha]),
        fixSha,
        commit1,
      )

      // Patch also applies onto commit1, but commit2 touched the file afterward.
      assert.deepEqual([...groups.keys()], [commit2])
      assert.deepEqual(groups.get(commit2), ['view.ts'])
    } finally {
      await rm(repoPath, { recursive: true, force: true })
    }
  })

  it('splitFixupsForFold coalesces a tip stack into one blob-replace fixup per target', async () => {
    const repoPath = await mkdtemp(path.join(tmpdir(), 'branch-review-coalesce-'))
    try {
      await git(repoPath, ['init', '--quiet', '--initial-branch=main'])
      await writeFile(path.join(repoPath, 'view.ts'), 'export const settings = { a: 1 }\n', 'utf8')
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'base'])

      await git(repoPath, ['checkout', '--quiet', '-b', 'feat'])
      await writeFile(path.join(repoPath, 'view.ts'), 'export const settings = { a: 1, b: 2 }\n', 'utf8')
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'feat'])
      const featSha = (await git(repoPath, ['rev-parse', 'HEAD'])).trim()

      await writeFile(
        path.join(repoPath, 'view.ts'),
        'export const settings = { a: 1, b: 2, required: true }\n',
        'utf8',
      )
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'fix(review): required'])
      const fix1 = (await git(repoPath, ['rev-parse', 'HEAD'])).trim()

      await writeFile(
        path.join(repoPath, 'view.ts'),
        'export const settings = { a: 1, b: 2, required: true, defaults: {} }\n',
        'utf8',
      )
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'fix(review): defaults'])
      const fix2 = (await git(repoPath, ['rev-parse', 'HEAD'])).trim()

      const commits = [
        commit(featSha, 'feat'),
        commit(fix1, 'fix(review): required', 'Applies review comment C1'),
        commit(fix2, 'fix(review): defaults', 'Applies review comment C2'),
      ]
      const split = await splitFixupsForFold(
        repoPath,
        commits,
        new Set([fix1, fix2]),
        new Map([
          [fix1, featSha],
          [fix2, featSha],
        ]),
      )

      assert.equal(split.rebaseFixShas.size, 1)
      assert.equal([...split.rebaseFixTargets.values()][0], featSha)
      const partSha = [...split.rebaseFixShas][0]!
      const blob = (
        await git(repoPath, ['rev-parse', `${partSha}:view.ts`])
      ).trim()
      const tipBlob = (await git(repoPath, ['rev-parse', `${fix2}:view.ts`])).trim()
      assert.equal(blob, tipBlob)
    } finally {
      await rm(repoPath, { recursive: true, force: true })
    }
  })

  it('partitionFixPathsByTarget sends early-commit hunks to the comment target and later call sites to later commits', async () => {
    const repoPath = await mkdtemp(path.join(tmpdir(), 'branch-review-split-'))
    try {
      await git(repoPath, ['init', '--quiet', '--initial-branch=main'])
      await writeFile(path.join(repoPath, 'base.txt'), 'base\n', 'utf8')
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'base'])

      await git(repoPath, ['checkout', '--quiet', '-b', 'feat'])
      await writeFile(path.join(repoPath, 'api.js'), 'export const SavedViews = {}\n', 'utf8')
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'add api'])
      const commit1 = (await git(repoPath, ['rev-parse', 'HEAD'])).trim()

      await writeFile(
        path.join(repoPath, 'manager.js'),
        "import { SavedViews } from './api.js'\nSavedViews.get()\n",
        'utf8',
      )
      await writeFile(
        path.join(repoPath, 'api.test.js'),
        "import { SavedViews } from './api.js'\nSavedViews.get()\n",
        'utf8',
      )
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'add manager'])
      const commit2 = (await git(repoPath, ['rev-parse', 'HEAD'])).trim()

      await writeFile(path.join(repoPath, 'api.js'), 'export const SavedViewsApi = {}\n', 'utf8')
      await writeFile(
        path.join(repoPath, 'manager.js'),
        "import { SavedViewsApi } from './api.js'\nSavedViewsApi.get()\n",
        'utf8',
      )
      await writeFile(
        path.join(repoPath, 'api.test.js'),
        "import { SavedViewsApi } from './api.js'\nSavedViewsApi.get()\n",
        'utf8',
      )
      await git(repoPath, ['add', '-A'])
      await git(repoPath, ['commit', '--quiet', '-m', 'fix(review): Add Api suffix'])
      const fixSha = (await git(repoPath, ['rev-parse', 'HEAD'])).trim()

      const commits = [
        commit(commit1, 'add api'),
        commit(commit2, 'add manager'),
        commit(fixSha, 'fix(review): Add Api suffix', 'Applies review comment C1'),
      ]
      const groups = await partitionFixPathsByTarget(
        repoPath,
        commits,
        new Set([fixSha]),
        fixSha,
        commit1,
      )

      assert.deepEqual(groups.get(commit1), ['api.js'])
      assert.equal(groups.get(commit2)?.sort().join(','), 'api.test.js,manager.js')

      const split = await splitFixupsForFold(
        repoPath,
        commits,
        new Set([fixSha]),
        new Map([[fixSha, commit1]]),
      )
      assert.equal(split.rebaseFixShas.size, 2)
      assert.equal(split.rebaseFixTargets.size, 2)
      assert.ok([...split.rebaseFixTargets.values()].includes(commit1))
      assert.ok([...split.rebaseFixTargets.values()].includes(commit2))
    } finally {
      await rm(repoPath, { recursive: true, force: true })
    }
  })

  it('buildShaRemapAfterFold preserves order without fix commits', () => {
    const before = [commit('111', 'one'), commit('222', 'two'), commit('333', 'fix(review): x')]
    const after = [commit('aaa', 'one'), commit('bbb', 'two')]
    const fixShas = new Set(['333'])
    const remap = buildShaRemapAfterFold(before, fixShas, after)
    assert.deepEqual([...remap.entries()], [
      ['111', 'aaa'],
      ['222', 'bbb'],
    ])
  })

  it('remapCommentsFileAfterFold drops folded fix shas from reviewedShas', () => {
    const file: CommentsFile = {
      version: 1,
      branch: 'b',
      baseBranch: 'main',
      updatedAt: '2024-01-01T00:00:00Z',
      comments: [],
      reviewedShas: ['222', '333'],
      messageEdits: {},
    }
    const remap = new Map([['222', 'bbb']])
    remapCommentsFileAfterFold(file, remap, new Set(['333']))
    assert.deepEqual(file.reviewedShas, ['bbb'])
  })

  it('remapCommentsFileAfterFold updates comments reviewed and message edits', () => {
    const file: CommentsFile = {
      version: 1,
      branch: 'b',
      baseBranch: 'main',
      updatedAt: '2024-01-01T00:00:00Z',
      comments: [
        {
          id: 'C1',
          kind: 'commit',
          commitSha: '222',
          body: 'n',
          createdAt: '2024-01-01T00:00:00Z',
          applyCommitSha: '333',
        },
      ],
      reviewedShas: ['222'],
      messageEdits: { '222': { subject: 'edited' } },
    }
    const remap = new Map([['222', 'bbb']])
    remapCommentsFileAfterFold(file, remap, new Set(['333']))
    assert.equal(file.comments[0]!.commitSha, 'bbb')
    assert.equal(file.comments[0]!.applyCommitSha, undefined)
    assert.deepEqual(file.reviewedShas, ['bbb'])
    assert.deepEqual(file.messageEdits, { bbb: { subject: 'edited' } })
  })

  it('pruneResolvedCommentsAfterHistoryRewrite removes resolved line and file comments on rewritten commits', () => {
    const file: CommentsFile = {
      version: 1,
      branch: 'b',
      baseBranch: 'main',
      updatedAt: '2024-01-01T00:00:00Z',
      comments: [
        {
          id: 'open',
          kind: 'line',
          commitSha: 'bbb',
          path: 'a.ts',
          line: 1,
          lineType: 'added',
          body: 'still open',
          createdAt: '2024-01-01T00:00:00Z',
        },
        {
          id: 'resolved-line',
          kind: 'line',
          commitSha: 'bbb',
          path: 'a.ts',
          line: 2,
          lineType: 'added',
          body: 'done',
          createdAt: '2024-01-01T00:00:00Z',
          resolved: true,
        },
        {
          id: 'resolved-file',
          kind: 'file',
          commitSha: 'bbb',
          path: 'b.ts',
          body: 'done',
          createdAt: '2024-01-01T00:00:00Z',
          resolved: true,
        },
        {
          id: 'resolved-commit',
          kind: 'commit',
          commitSha: 'bbb',
          body: 'keep commit notes',
          createdAt: '2024-01-01T00:00:00Z',
          resolved: true,
        },
      ],
      reviewedShas: [],
      messageEdits: {},
    }
    pruneResolvedCommentsAfterHistoryRewrite(file, new Set(['bbb']))
    assert.deepEqual(
      file.comments.map((comment) => comment.id),
      ['open', 'resolved-commit'],
    )
  })

  it('when commit subject starts with fixup! then isGitFixupCommit and isFoldableFixCommit return true', () => {
    const fixup = commit('222', 'fixup! feat: add widget')
    const normal = commit('111', 'feat: add widget')

    assert.equal(isGitFixupCommit(fixup), true)
    assert.equal(isFoldableFixCommit(fixup), true)
    assert.equal(isGitFixupCommit(normal), false)
    assert.equal(isFoldableFixCommit(normal), false)
  })

  it('when a git fixup commit matches an earlier commit subject then resolveReviewFixTargets maps it', () => {
    const commits = [
      commit('111', 'feat: add widget'),
      commit('222', 'feat: add tests'),
      commit('333', 'fixup! feat: add widget'),
    ]
    const fixes = [commits[2]!]

    const targets = resolveReviewFixTargets(commits, fixes, [])

    assert.equal(targets.get('333'), '111')
  })

  it('when a git fixup commit has no matching earlier commit then resolveReviewFixTargets throws', () => {
    const commits = [
      commit('111', 'feat: add widget'),
      commit('222', 'fixup! feat: missing commit'),
    ]
    const fixes = [commits[1]!]

    assert.throws(() => resolveReviewFixTargets(commits, fixes, []), /Could not find a branch commit/)
  })

  it('when an open comment and a later fixup touch the same file on the same commit then decideApplyOrder picks fixups-first', () => {
    const commits = [
      commit('111', 'feat: add calc'),
      commit('222', 'fixup! feat: add calc'),
    ]
    const openComments: Comment[] = [
      {
        id: 'C1',
        kind: 'line',
        commitSha: '111',
        path: 'calc.js',
        line: 1,
        lineType: 'added',
        body: 'rename param',
        createdAt: '2026-01-01T00:00:00Z',
      },
    ]

    const order = decideApplyOrder({
      commits,
      fixCommits: [commits[1]!],
      fixTargetBySha: new Map([['222', '111']]),
      fixPathsBySha: new Map([['222', ['calc.js']]]),
      openComments,
    })

    assert.equal(order, 'fixups-first')
  })

  it('when an open comment and a later fixup touch different files on the same commit then decideApplyOrder picks comments-first', () => {
    const commits = [
      commit('111', 'feat: add files'),
      commit('222', 'fixup! feat: add files'),
    ]
    const openComments: Comment[] = [
      {
        id: 'C1',
        kind: 'line',
        commitSha: '111',
        path: 'alpha.txt',
        line: 1,
        lineType: 'added',
        body: 'update alpha',
        createdAt: '2026-01-01T00:00:00Z',
      },
    ]

    const order = decideApplyOrder({
      commits,
      fixCommits: [commits[1]!],
      fixTargetBySha: new Map([['222', '111']]),
      fixPathsBySha: new Map([['222', ['beta.txt']]]),
      openComments,
    })

    assert.equal(order, 'comments-first')
  })

  it('when an open comment sits directly on a fixup commit then decideApplyOrder picks comments-first', () => {
    const commits = [
      commit('111', 'feat: add calc'),
      commit('222', 'fixup! feat: add calc'),
    ]
    const openComments: Comment[] = [
      {
        id: 'C1',
        kind: 'line',
        commitSha: '222',
        path: 'calc.js',
        line: 1,
        lineType: 'added',
        body: 'tweak the fixup itself',
        createdAt: '2026-01-01T00:00:00Z',
      },
    ]

    const order = decideApplyOrder({
      commits,
      fixCommits: [commits[1]!],
      fixTargetBySha: new Map([['222', '111']]),
      fixPathsBySha: new Map([['222', ['calc.js']]]),
      openComments,
    })

    assert.equal(order, 'comments-first')
  })
})