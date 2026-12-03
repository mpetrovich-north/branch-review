import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import type { NextFunction, Request, Response } from 'express'
import { localOnly } from '../server/local-only.js'

type Outcome = { status: number | null; passed: boolean }

function run(headers: Record<string, string>): Outcome {
  const outcome: Outcome = { status: null, passed: false }
  const request = { headers } as unknown as Request
  const response = {
    status(code: number) {
      outcome.status = code
      return { json: () => undefined }
    },
  } as unknown as Response
  const next: NextFunction = () => {
    outcome.passed = true
  }
  localOnly(8787)(request, response, next)
  return outcome
}

describe('localOnly', () => {
  test('when the host is localhost and there is no origin then the request passes', () => {
    const outcome = run({ host: 'localhost:8787' })
    assert.equal(outcome.passed, true)
  })

  test('when the origin is the server itself then the request passes', () => {
    const outcome = run({ host: '127.0.0.1:8787', origin: 'http://localhost:8787' })
    assert.equal(outcome.passed, true)
  })

  test('when the origin is the vite dev server then the request passes', () => {
    const outcome = run({ host: 'localhost:8787', origin: 'http://localhost:5173' })
    assert.equal(outcome.passed, true)
  })

  test('when the origin is another website then the request is blocked with 403', () => {
    const outcome = run({ host: 'localhost:8787', origin: 'https://evil.example' })
    assert.equal(outcome.passed, false)
    assert.equal(outcome.status, 403)
  })

  test('when the origin is localhost on an unrelated port then the request is blocked with 403', () => {
    const outcome = run({ host: 'localhost:8787', origin: 'http://localhost:3000' })
    assert.equal(outcome.passed, false)
    assert.equal(outcome.status, 403)
  })

  test('when the host is not a loopback name then the request is blocked with 403', () => {
    const outcome = run({ host: 'evil.example:8787' })
    assert.equal(outcome.passed, false)
    assert.equal(outcome.status, 403)
  })
})
