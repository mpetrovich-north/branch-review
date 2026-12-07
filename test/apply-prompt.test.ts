import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import {
  buildFixPrompt,
  buildQuestionPrompt,
  latestReviewerInstruction,
} from '../server/apply/question-prompt.js'

describe('apply prompts', () => {
  it('latestReviewerInstruction uses the newest reviewer reply', () => {
    const instruction = latestReviewerInstruction({
      id: 'c1',
      kind: 'line',
      commitSha: 'abc',
      path: 'f.ts',
      line: 1,
      lineType: 'added',
      body: 'Should these be class constants?',
      createdAt: new Date().toISOString(),
      replies: [
        {
          id: 'r1',
          role: 'agent',
          body: 'Yes, use ClassVar on the manager.',
          createdAt: new Date().toISOString(),
        },
        {
          id: 'r2',
          role: 'reviewer',
          body: 'move them to class vars as suggested',
          createdAt: new Date().toISOString(),
        },
      ],
    })
    assert.equal(instruction, 'move them to class vars as suggested')
  })

  it('buildFixPrompt includes the instruction to apply block', () => {
    const prompt = buildFixPrompt('context', {
      id: 'c1',
      kind: 'line',
      commitSha: 'abc',
      path: 'saved_view_manager.py',
      line: 14,
      lineType: 'added',
      body: 'Should these be class constants?',
      createdAt: new Date().toISOString(),
      replies: [
        {
          id: 'r2',
          role: 'reviewer',
          body: 'move them to class vars as suggested',
          createdAt: new Date().toISOString(),
        },
      ],
    }, 'saved_view_manager.py')
    assert.match(prompt, /Instruction to apply \(required\)/)
    assert.match(prompt, /move them to class vars as suggested/)
    assert.match(prompt, /Primary file: saved_view_manager\.py/)
    assert.match(prompt, /Commit and diff context/)
    assert.match(prompt, /context/)
  })

  it('buildQuestionPrompt includes the commit and diff context', () => {
    const prompt = buildQuestionPrompt(
      {
        id: 'c1',
        kind: 'commit',
        commitSha: 'abc123',
        body: 'do we really need all the removals in this commit?',
        createdAt: new Date().toISOString(),
      },
      'Commit: abc123\nSubject: Drop dead helpers\n\n- deadFn()',
    )
    assert.match(prompt, /Do not claim you lack the diff/)
    assert.match(prompt, /Commit and diff context/)
    assert.match(prompt, /Subject: Drop dead helpers/)
    assert.match(prompt, /do we really need all the removals/)
  })
})