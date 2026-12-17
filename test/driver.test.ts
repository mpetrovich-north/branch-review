import assert from 'node:assert/strict'
import { access, mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { describe, test } from 'node:test'
import {
  agentEnv,
  buildDriverInvocation,
  DriverUnavailableError,
  runApplyDriver,
} from '../server/apply/driver.js'
import { createFakeBin } from './helpers.js'

describe('buildDriverInvocation', () => {
  test('when claude edits then the args allow file edits only', () => {
    const { args } = buildDriverInvocation('claude', 'edit', 'fix it')
    assert.deepEqual(args, [
      '-p',
      'fix it',
      '--output-format',
      'text',
      '--permission-mode',
      'acceptEdits',
    ])
  })

  test('when claude asks then the args grant no permission mode', () => {
    const { args } = buildDriverInvocation('claude', 'ask', 'why?')
    assert.deepEqual(args, ['-p', 'why?', '--output-format', 'text'])
  })

  test('when cursor edits then the args force-allow and trust the workspace', () => {
    const { args } = buildDriverInvocation('cursor', 'edit', 'fix it')
    assert.deepEqual(args, ['-p', '--trust', '--force', 'fix it', '--output-format', 'text'])
  })

  test('when cursor asks then the args use read-only ask mode and omit force', () => {
    const { args } = buildDriverInvocation('cursor', 'ask', 'why?')
    assert.deepEqual(args, ['-p', '--trust', '--mode', 'ask', 'why?', '--output-format', 'text'])
    assert.ok(!args.includes('--force'))
  })

  test('when no model is given then the args omit the model flag', () => {
    const claudeInvocation = buildDriverInvocation('claude', 'edit', 'fix it', '')
    const cursorInvocation = buildDriverInvocation('cursor', 'edit', 'fix it', '   ')

    assert.ok(!claudeInvocation.args.includes('--model'))
    assert.ok(!cursorInvocation.args.includes('--model'))
  })

  test('when a model is given for claude then the model flag comes before the prompt flag', () => {
    const { args } = buildDriverInvocation('claude', 'edit', 'fix it', 'claude-sonnet-4-5')

    assert.deepEqual(args, [
      '--model',
      'claude-sonnet-4-5',
      '-p',
      'fix it',
      '--output-format',
      'text',
      '--permission-mode',
      'acceptEdits',
    ])
  })

  test('when a model is given for cursor then the model flag is included and the prompt stays after the flags', () => {
    const { args } = buildDriverInvocation('cursor', 'edit', 'fix it', 'gpt-5')

    assert.deepEqual(args, [
      '-p',
      '--trust',
      '--model',
      'gpt-5',
      '--force',
      'fix it',
      '--output-format',
      'text',
    ])
    const outputFormatIndex = args.indexOf('--output-format')
    assert.equal(args[outputFormatIndex - 1], 'fix it')
  })
})

describe('runApplyDriver', () => {
  async function emptyCwd(): Promise<string> {
    return mkdtemp(path.join(tmpdir(), 'branch-review-cwd-'))
  }

  test('when the cursor cli exists then it receives the prompt and its output is returned', async () => {
    const bin = await createFakeBin({
      agent: 'printf "%s\\n" "$@" > "$RECORD"\necho "all done"',
    })
    const cwd = await emptyCwd()
    const record = path.join(cwd, 'args.txt')
    try {
      const env = agentEnv({ PATH: bin.dir, RECORD: record }, [])
      const output = await runApplyDriver('cursor', cwd, 'rename total', 'edit', env)
      const recorded = await readFile(record, 'utf8')
      const argLines = recorded.trim().split('\n')
      assert.equal(output.trim(), 'all done')
      assert.ok(argLines.includes('rename total'))
      assert.ok(argLines.includes('--force'))
    } finally {
      await bin.cleanup()
      await rm(cwd, { recursive: true, force: true })
    }
  })

  test('when no cli is installed then it throws the unavailable error with install steps', async () => {
    const bin = await createFakeBin({})
    const cwd = await emptyCwd()
    try {
      const env = agentEnv({ PATH: bin.dir }, [])
      await assert.rejects(
        () => runApplyDriver('claude', cwd, 'fix', 'edit', env),
        (error: unknown) => {
          assert.ok(error instanceof DriverUnavailableError)
          assert.match(error.message, /Claude Code CLI was not found/)
          assert.match(error.message, /npm install -g @anthropic-ai\/claude-code/)
          return true
        },
      )
    } finally {
      await bin.cleanup()
      await rm(cwd, { recursive: true, force: true })
    }
  })

  test('when the cli exits with an error then the message carries its stderr and a login hint', async () => {
    const bin = await createFakeBin({
      agent: 'echo "Not logged in" >&2\nexit 1',
    })
    const cwd = await emptyCwd()
    try {
      const env = agentEnv({ PATH: bin.dir }, [])
      await assert.rejects(
        () => runApplyDriver('cursor', cwd, 'fix', 'edit', env),
        (error: unknown) => {
          assert.ok(error instanceof Error)
          assert.match(error.message, /Cursor Agent exited with an error/)
          assert.match(error.message, /Not logged in/)
          assert.match(error.message, /agent login/)
          return true
        },
      )
    } finally {
      await bin.cleanup()
      await rm(cwd, { recursive: true, force: true })
    }
  })

  test('when an override command is set then the prompt reaches it on stdin and never the shell', async () => {
    const cwd = await emptyCwd()
    const received = path.join(cwd, 'received.txt')
    const injected = path.join(cwd, 'injected.txt')
    const prompt = `Rename it. $(touch ${injected}) \`touch ${injected}\``
    try {
      const env = agentEnv(
        {
          PATH: process.env.PATH,
          BRANCH_REVIEW_APPLY_CMD: `cat > "${received}"; echo "mode=$BRANCH_REVIEW_MODE"`,
        },
        [],
      )
      const output = await runApplyDriver('cursor', cwd, prompt, 'ask', env)
      const stdinText = await readFile(received, 'utf8')
      assert.equal(stdinText, prompt)
      assert.equal(output.trim(), 'mode=ask')
      await assert.rejects(() => access(injected))
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  })
})
