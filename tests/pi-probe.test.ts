import test from 'node:test'
import assert from 'node:assert/strict'

import { probeEngine } from '../src/agent/pi-probe.js'

/**
 * The gate for the migration's first door.
 *
 * It is tested with an injected loader rather than the real package: the suite runs from a copy of the tree
 * without node_modules, so importing the engine here would fail for a reason that has nothing to do with the
 * question. The real import is checked by scripts/probe-pi-engine.mjs, which runs in the repository.
 */
test('a loader that returns the engine with createAgentSession passes', async () => {
  const probe = await probeEngine(async () => ({ createAgentSession: () => undefined, version: '1.5.2' }))
  assert.deepEqual(probe, { loaded: true, version: '1.5.2', problem: null })
})

test('a loader that returns something without createAgentSession fails, and says which part is missing', async () => {
  const probe = await probeEngine(async () => ({}))
  assert.equal(probe.loaded, false)
  assert.match(probe.problem ?? '', /createAgentSession/)
})

test('a loader that throws is reported, not re-thrown: a probe that throws cannot be read', async () => {
  const probe = await probeEngine(async () => {
    throw new Error('ERR_REQUIRE_ESM')
  })
  assert.deepEqual(probe, { loaded: false, version: null, problem: 'ERR_REQUIRE_ESM' })
})
