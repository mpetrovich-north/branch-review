import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildShaRemapAfterFold,
  isFoldableFixCommit,
  isGitFixupCommit,
  isReviewFixCommit,
  pruneResolvedCommentsAfterHistoryRewrite,
  remapCommentsFileAfterFold,
  resolveReviewFixTargets,
} from '../server/apply/cleanup-commits.js'
import type { Comment, CommentsFile } from '../server/schema.js'
import type { CommitSummary } from '../server/git.js'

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

  it('when a fixup subject matches two commits without a target SHA then cleanup rejects it', () => {
    const fix = commit('333', 'fixup! same')
    const commits = [commit('111', 'same'), commit('222', 'same'), fix]

    const resolve = () => resolveReviewFixTargets(commits, [fix], [])

    assert.throws(resolve, /Ambiguous fixup/)
  })
})