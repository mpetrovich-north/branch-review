import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  checkReportCoverage,
  mapOldToNewShas,
  parsePlanReport,
  remapCommentsFileAfterRewrite,
} from '../server/apply/planner.js'
import type { Comment, CommentsFile } from '../server/schema.js'

const SHA_A = 'a'.repeat(40)
const SHA_B = 'b'.repeat(40)
const SHA_C = 'c'.repeat(40)
const SHA_D = 'd'.repeat(40)
const SHA_E = 'e'.repeat(40)

describe('parsePlanReport', () => {
  it('when the output has a fenced report between markers then the comments are read', () => {
    const output = [
      'Thinking...',
      'BRANCH_REVIEW_REPORT_BEGIN',
      '```json',
      '{"comments":[{"id":"c1","status":"applied","summary":"Done."}]}',
      '```',
      'BRANCH_REVIEW_REPORT_END',
    ].join('\n')
    const report = parsePlanReport(output)
    const statuses = report.comments.map((entry) => entry.status)
    assert.deepEqual(statuses, ['applied'])
    assert.deepEqual(report.commits, [])
  })

  it('when the output has no markers then it throws', () => {
    assert.throws(() => parsePlanReport('done'), /did not return a report/)
  })

  it('when the json has an unknown status then it throws', () => {
    const output =
      'BRANCH_REVIEW_REPORT_BEGIN\n{"comments":[{"id":"c1","status":"maybe"}]}\nBRANCH_REVIEW_REPORT_END'
    assert.throws(() => parsePlanReport(output), /could not be read/)
  })
})

describe('checkReportCoverage', () => {
  it('when an id is missing, repeated, or unknown then each is listed', () => {
    const report = parsePlanReport(
      'BRANCH_REVIEW_REPORT_BEGIN\n{"comments":[{"id":"c1","status":"applied"},{"id":"c1","status":"applied"},{"id":"zz","status":"applied"}]}\nBRANCH_REVIEW_REPORT_END',
    )
    const coverage = checkReportCoverage(report, ['c1', 'c2'])
    assert.deepEqual(coverage, { missing: ['c2'], repeated: ['c1'], unknown: ['zz'] })
  })
})

describe('mapOldToNewShas', () => {
  it('when a commit has the same patch id then it maps to the new sha as the same content', () => {
    const mapping = mapOldToNewShas({
      oldShas: [SHA_A, SHA_B],
      newShas: [SHA_A, SHA_C],
      oldPatchIds: new Map([[SHA_B, 'p1']]),
      newPatchIds: new Map([[SHA_C, 'p1']]),
      reported: [],
    })
    assert.equal(mapping.map.get(SHA_A), SHA_A)
    assert.equal(mapping.map.get(SHA_B), SHA_C)
    assert.deepEqual([...mapping.sameContent].sort(), [SHA_A, SHA_B])
  })

  it('when a commit was split then it maps to the first reported new commit and is not the same content', () => {
    const mapping = mapOldToNewShas({
      oldShas: [SHA_A],
      newShas: [SHA_B, SHA_C],
      oldPatchIds: new Map([[SHA_A, 'p1']]),
      newPatchIds: new Map([
        [SHA_B, 'p2'],
        [SHA_C, 'p3'],
      ]),
      reported: [{ old: SHA_A, new: [SHA_B, SHA_C] }],
    })
    assert.equal(mapping.map.get(SHA_A), SHA_B)
    assert.equal(mapping.sameContent.size, 0)
  })

  it('when the report uses a short sha then it still maps', () => {
    const mapping = mapOldToNewShas({
      oldShas: [SHA_A],
      newShas: [SHA_B],
      oldPatchIds: new Map(),
      newPatchIds: new Map(),
      reported: [{ old: SHA_A.slice(0, 8), new: [SHA_B.slice(0, 8)] }],
    })
    assert.equal(mapping.map.get(SHA_A), SHA_B)
  })

  it('when a commit is dropped and not reported then it has no mapping', () => {
    const mapping = mapOldToNewShas({
      oldShas: [SHA_A],
      newShas: [],
      oldPatchIds: new Map(),
      newPatchIds: new Map(),
      reported: [],
    })
    assert.equal(mapping.map.has(SHA_A), false)
  })
})

function commitComment(id: string, commitSha: string, extra: Partial<Comment> = {}): Comment {
  return {
    id,
    kind: 'commit',
    commitSha,
    body: 'note',
    createdAt: '2026-01-01T00:00:00.000Z',
    ...extra,
  } as Comment
}

function fileWith(overrides: Partial<CommentsFile>): CommentsFile {
  return {
    version: 1,
    branch: 'feat/x',
    baseBranch: 'main',
    updatedAt: '2026-01-01T00:00:00.000Z',
    comments: [],
    messageEdits: {},
    reviewedShas: [],
    ...overrides,
  }
}

describe('remapCommentsFileAfterRewrite', () => {
  it('when commits are rewritten then comments, reviewed marks and message edits follow only unchanged commits', () => {
    const file = fileWith({
      comments: [commitComment('on-split', SHA_A, { resolved: true }), commitComment('on-kept', SHA_B)],
      reviewedShas: [SHA_A, SHA_B],
      messageEdits: { [SHA_A]: { subject: 'x' }, [SHA_B]: { subject: 'y' } },
    })
    const mapping = {
      map: new Map([
        [SHA_A, SHA_C],
        [SHA_B, SHA_D],
      ]),
      sameContent: new Set([SHA_B]),
    }
    const result = remapCommentsFileAfterRewrite(file, mapping, new Set([SHA_A, SHA_B]), SHA_E)
    const shas = file.comments.map((comment) => comment.commitSha)
    assert.deepEqual(shas, [SHA_C, SHA_D])
    assert.deepEqual(file.reviewedShas, [SHA_D])
    assert.deepEqual(file.messageEdits, { [SHA_D]: { subject: 'y' } })
    assert.equal(result.droppedMessageEdits, 1)
  })

  it('when a resolved line comment sits on a rewritten commit then it is dropped', () => {
    const lineComment = {
      id: 'l1',
      kind: 'line',
      commitSha: SHA_A,
      path: 'f.ts',
      line: 1,
      lineType: 'added',
      body: 'x',
      createdAt: '2026-01-01T00:00:00.000Z',
      resolved: true,
    } as Comment
    const file = fileWith({ comments: [lineComment] })
    const mapping = { map: new Map([[SHA_A, SHA_C]]), sameContent: new Set<string>() }
    remapCommentsFileAfterRewrite(file, mapping, new Set([SHA_A]), SHA_E)
    assert.deepEqual(file.comments, [])
  })

  it('when a resolved line comment still has applyCommitSha then it is kept for fold', () => {
    const fixSha = 'f'.repeat(40)
    const remappedFixSha = '1'.repeat(40)
    const lineComment = {
      id: 'l-fold',
      kind: 'line',
      commitSha: SHA_A,
      path: 'f.ts',
      line: 1,
      lineType: 'added',
      body: 'inline these',
      createdAt: '2026-01-01T00:00:00.000Z',
      resolved: true,
      applyCommitSha: fixSha,
    } as Comment
    const file = fileWith({ comments: [lineComment] })
    const mapping = {
      map: new Map([
        [SHA_A, SHA_C],
        [fixSha, remappedFixSha],
      ]),
      sameContent: new Set<string>(),
    }
    remapCommentsFileAfterRewrite(file, mapping, new Set([SHA_A, fixSha]), SHA_E)
    assert.equal(file.comments.length, 1)
    assert.equal(file.comments[0]?.id, 'l-fold')
    assert.equal(file.comments[0]?.commitSha, SHA_C)
    assert.equal(file.comments[0]?.applyCommitSha, remappedFixSha)
  })

  it('when a commit has no mapping then its commit comment moves to the fallback sha', () => {
    const file = fileWith({ comments: [commitComment('c1', SHA_A)] })
    const mapping = { map: new Map<string, string>(), sameContent: new Set<string>() }
    remapCommentsFileAfterRewrite(file, mapping, new Set([SHA_A]), SHA_E)
    assert.equal(file.comments[0]?.commitSha, SHA_E)
  })
})
