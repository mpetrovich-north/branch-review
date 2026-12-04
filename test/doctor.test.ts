import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import { detectDrivers, resolveApplyDriver } from '../server/apply/doctor.js'
import { agentEnv } from '../server/apply/driver.js'
import { createFakeBin } from './helpers.js'

const SIGNED_IN_CURSOR = `case "$1" in
  --version) echo "2026.01.01-abc" ;;
  status) echo "Logged in as someone@example.com" ;;
esac`

const SIGNED_OUT_CURSOR = `case "$1" in
  --version) echo "2026.01.01-abc" ;;
  status) echo "Not logged in" ; exit 1 ;;
esac`

const CLAUDE = 'echo "1.2.3 (Claude Code)"'

describe('detectDrivers', () => {
  test('when no cli is installed then both are missing and cursor is suggested', async () => {
    const bin = await createFakeBin({})
    try {
      const env = agentEnv({ PATH: bin.dir }, [])
      const report = await detectDrivers({ env })
      const installed = report.drivers.map((status) => status.installed)
      assert.deepEqual(installed, [false, false])
      assert.equal(report.suggested, 'cursor')
    } finally {
      await bin.cleanup()
    }
  })

  test('when cursor is signed in then it is ready and suggested', async () => {
    const bin = await createFakeBin({ agent: SIGNED_IN_CURSOR })
    try {
      const env = agentEnv({ PATH: bin.dir }, [])
      const report = await detectDrivers({ env })
      const cursor = report.drivers.find((status) => status.driver === 'cursor')
      assert.equal(cursor?.installed, true)
      assert.equal(cursor?.signedIn, true)
      assert.equal(cursor?.version, '2026.01.01-abc')
      assert.equal(cursor?.hint, null)
      assert.equal(report.suggested, 'cursor')
    } finally {
      await bin.cleanup()
    }
  })

  test('when only claude is installed then it is suggested and its sign-in is unchecked', async () => {
    const bin = await createFakeBin({ claude: CLAUDE })
    try {
      const env = agentEnv({ PATH: bin.dir }, [])
      const report = await detectDrivers({ env })
      const claude = report.drivers.find((status) => status.driver === 'claude')
      assert.equal(claude?.installed, true)
      assert.equal(claude?.signedIn, null)
      assert.equal(report.suggested, 'claude')
    } finally {
      await bin.cleanup()
    }
  })

  test('when cursor is signed out and claude is installed then claude is suggested', async () => {
    const bin = await createFakeBin({ agent: SIGNED_OUT_CURSOR, claude: CLAUDE })
    try {
      const env = agentEnv({ PATH: bin.dir }, [])
      const report = await detectDrivers({ env })
      const cursor = report.drivers.find((status) => status.driver === 'cursor')
      assert.equal(cursor?.signedIn, false)
      assert.match(cursor?.hint ?? '', /agent login/)
      assert.equal(report.suggested, 'claude')
    } finally {
      await bin.cleanup()
    }
  })

  test('when cursor is signed out and nothing else is installed then cursor is still suggested', async () => {
    const bin = await createFakeBin({ agent: SIGNED_OUT_CURSOR })
    try {
      const env = agentEnv({ PATH: bin.dir }, [])
      const report = await detectDrivers({ env })
      assert.equal(report.suggested, 'cursor')
    } finally {
      await bin.cleanup()
    }
  })
})

describe('resolveApplyDriver', () => {
  test('when the config names a driver then that driver is used without detection', async () => {
    const driver = await resolveApplyDriver('claude')
    assert.equal(driver, 'claude')
  })
})
