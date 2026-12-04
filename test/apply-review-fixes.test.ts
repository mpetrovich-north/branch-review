import assert from 'node:assert/strict'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, test } from 'node:test'
import { applyReviewFixes } from '../server/apply/cleanup-commits.js'
import {
  addComment,
  readComments,
  upsertMessageEdit,
  writeConfig,
} from '../server/review-store.js'
import { createFixtureRepo, git, type Fixture } from './helpers.js'

const FAKE_AGENT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  'fake-plan-agent.mjs',
)

function agentEnv(scenario: string): NodeJS.ProcessEnv {
  return {
    ...process.env,
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.com',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.com',
    BRANCH_REVIEW_APPLY_CMD: `"${process.execPath}" "${FAKE_AGENT}"`,
    FAKE_SCENARIO: scenario,
  }
}

async function configure(fixture: Fixture): Promise<void> {
  await writeConfig(fixture.repoPath, {
    baseBranch: 'main',
    reviewBranch: 'feat/sum',
    autoApplyDriver: 'cursor',
  })
}

async function addCommitComment(fixture: Fixture, body: string): Promise<string> {
  const file = await addComment(fixture.repoPath, 'feat/sum', 'main', {
    kind: 'commit',
    commitSha: fixture.reviewSha,
    body,
  })
  const created = file.comments.at(-1)
  assert.ok(created)
  return created.id
}

async function tip(fixture: Fixture): Promise<string> {
  const out = await git(fixture.repoPath, ['rev-parse', 'feat/sum'])
  return out.trim()
}

async function commitSubjects(fixture: Fixture): Promise<string[]> {
  const out = await git(fixture.repoPath, ['log', '--reverse', '--format=%s', 'main..feat/sum'])
  return out.trim().split('\n').filter(Boolean)
}

describe('applyReviewFixes', () => {
  test('when the only change is a saved commit message edit then the message is rewritten and no agent runs', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      await upsertMessageEdit(fixture.repoPath, 'feat/sum', 'main', fixture.reviewSha, {
        subject: 'Sum values, not count',
      })

      const env = agentEnv('no-report')
      const result = await applyReviewFixes(fixture.repoPath, { env })

      const subjects = await commitSubjects(fixture)
      assert.deepEqual(subjects, ['Sum values, not count'])
      assert.equal(result.messagesApplied, 1)
      assert.equal(result.historyRewritten, false)
    } finally {
      await fixture.cleanup()
    }
  })

  test('when a commit comment asks for a split then the commit is split, the old tip is kept, and the comment resolves', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      const id = await addCommitComment(fixture, 'Split this into calc and version commits')
      const oldTree = (await git(fixture.repoPath, ['rev-parse', 'feat/sum^{tree}'])).trim()

      const env = agentEnv('split')
      const result = await applyReviewFixes(fixture.repoPath, { env })

      const subjects = await commitSubjects(fixture)
      const newTree = (await git(fixture.repoPath, ['rev-parse', 'feat/sum^{tree}'])).trim()
      const backupSha = (await git(fixture.repoPath, ['rev-parse', result.backupRef ?? 'missing'])).trim()
      const file = await readComments(fixture.repoPath, 'feat/sum', 'main')
      const comment = file.comments.find((entry) => entry.id === id)
      const newShas = (await git(fixture.repoPath, ['rev-list', 'main..feat/sum'])).trim().split('\n')
      assert.deepEqual(subjects, ['Sum item values', 'Add version constant'])
      assert.equal(newTree, oldTree)
      assert.equal(backupSha, fixture.reviewSha)
      assert.equal(result.historyRewritten, true)
      assert.equal(comment?.resolved, true)
      assert.ok(newShas.includes(comment?.commitSha ?? ''))
      assert.equal(comment?.replies?.at(-1)?.body, 'Split into two commits.')
    } finally {
      await fixture.cleanup()
    }
  })

  test('when the review branch is not checked out then the split still moves the branch', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      await addCommitComment(fixture, 'Split this into calc and version commits')
      await git(fixture.repoPath, ['checkout', '--quiet', 'main'])

      const env = agentEnv('split')
      await applyReviewFixes(fixture.repoPath, { env })

      const subjects = await commitSubjects(fixture)
      assert.deepEqual(subjects, ['Sum item values', 'Add version constant'])
    } finally {
      await fixture.cleanup()
    }
  })

  test('when two comments conflict then nothing is applied and each comment gets a reply that names the other', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      const firstId = await addCommitComment(fixture, 'Combine this with the next commit')
      const secondId = await addCommitComment(fixture, 'Keep this commit on its own')

      const env = agentEnv('conflict')
      await assert.rejects(
        () => applyReviewFixes(fixture.repoPath, { env }),
        (error: Error) => {
          assert.match(error.message, /Nothing was applied/)
          assert.ok(error.message.includes(firstId.slice(-8)))
          assert.ok(error.message.includes(secondId.slice(-8)))
          assert.match(error.message, /Conflicts with/)
          return true
        },
      )

      const file = await readComments(fixture.repoPath, 'feat/sum', 'main')
      const first = file.comments.find((entry) => entry.id === firstId)
      const second = file.comments.find((entry) => entry.id === secondId)
      const firstReply = first?.replies?.at(-1)?.body ?? ''
      assert.equal(await tip(fixture), fixture.reviewSha)
      assert.equal(first?.resolved, undefined)
      assert.equal(second?.resolved, undefined)
      assert.match(firstReply, /Conflicts with/)
      assert.ok(firstReply.includes(secondId.slice(-8)))
      assert.equal(first?.applyingAt, undefined)
    } finally {
      await fixture.cleanup()
    }
  })

  test('when the agent only answers a question then the comment resolves and the branch does not move', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      const id = await addCommitComment(fixture, 'Why sum instead of count?')

      const env = agentEnv('answer')
      const result = await applyReviewFixes(fixture.repoPath, { env })

      const file = await readComments(fixture.repoPath, 'feat/sum', 'main')
      const comment = file.comments.find((entry) => entry.id === id)
      assert.equal(await tip(fixture), fixture.reviewSha)
      assert.equal(result.historyRewritten, false)
      assert.equal(result.commentsAnswered, 1)
      assert.equal(comment?.resolved, true)
      assert.equal(comment?.replies?.at(-1)?.body, 'Because it adds the values.')
    } finally {
      await fixture.cleanup()
    }
  })

  test('when the agent returns no report then nothing is applied', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      const id = await addCommitComment(fixture, 'Split this commit')

      const env = agentEnv('no-report')
      await assert.rejects(() => applyReviewFixes(fixture.repoPath, { env }), /did not return a report/)

      const file = await readComments(fixture.repoPath, 'feat/sum', 'main')
      const comment = file.comments.find((entry) => entry.id === id)
      assert.equal(await tip(fixture), fixture.reviewSha)
      assert.equal(comment?.resolved, undefined)
      assert.equal(comment?.applyingAt, undefined)
    } finally {
      await fixture.cleanup()
    }
  })

  test('when the agent leaves uncommitted changes then nothing is applied', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      await addCommitComment(fixture, 'Tidy calc')

      const env = agentEnv('dirty')
      await assert.rejects(() => applyReviewFixes(fixture.repoPath, { env }), /uncommitted changes/)

      assert.equal(await tip(fixture), fixture.reviewSha)
    } finally {
      await fixture.cleanup()
    }
  })

  test('when there is nothing to apply then it fails with a clear message', async () => {
    const fixture = await createFixtureRepo()
    try {
      await configure(fixture)
      const env = agentEnv('no-report')
      await assert.rejects(() => applyReviewFixes(fixture.repoPath, { env }), /Nothing to apply/)
    } finally {
      await fixture.cleanup()
    }
  })
})
