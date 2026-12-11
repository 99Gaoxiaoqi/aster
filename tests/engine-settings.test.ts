/**
 * @kind detection
 *
 * The settings section's four words are only useful if they are the four *different* answers a person
 * can act on, so each one is pinned to the fact that produces it:
 *
 *   ready        the catalog says ready **and** it lists a model (the catalog's own `usableEngines`
 *                predicate - an engine that is ready with nothing to run cannot start a turn)
 *   needs-config the catalog says needs-config
 *   missing      a CLI Aster looks for by name appears in no answer at all
 *   unusable     found, and it will not run; the reason is quoted, never reworded
 *
 * The last two are the pair that used to collapse into one sentence. #52's follow-up is the reason
 * they must stay apart: "install it" is the wrong instruction for somebody who already installed it,
 * and the only way to keep the instruction right is to keep the two facts separate all the way down
 * to the row.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { detectCliEngines, forgetCliEngines, unusableEngines } from '../src/agent/cli-detect'
import { anyEngineUsable, engineSettingsRows, KNOWN_CLI_ENGINES } from '../src/shared/engine-settings'
import { CLAUDE_ENGINE, CODEX_ENGINE } from '../src/shared/engines'
import type { EngineInfo } from '../src/shared/engines'

const engine = (over: Partial<EngineInfo> & { id: string }): EngineInfo => ({
  id: over.id,
  name: over.name ?? over.id,
  state: over.state ?? 'ready',
  supportsImages: false,
  models:
    over.models ??
    [{ id: 'model-a', name: 'model-a', effortLevels: [] }],
  ...(over.reason === undefined ? {} : { reason: over.reason }),
  ...(over.version === undefined ? {} : { version: over.version })
})

test('each of the four states appears once, for the fact that produces it', () => {
  const rows = engineSettingsRows({
    engines: [
      engine({ id: 'pi', name: 'pi', state: 'ready' }),
      engine({ id: 'direct', name: 'Direct', state: 'needs-config', reason: 'Connect a model and key first.' })
    ],
    unavailableEngines: [{ id: 'claude-code', name: 'Claude Code', reason: 'CLI exited with code 1', failure: 'exit' }],
    // `codex` is in no answer at all: Aster looked and did not find it.
    knownClis: ['claude-code', 'codex']
  })
  assert.deepEqual(
    rows.map((row) => [row.id, row.state]),
    [
      ['pi', 'ready'],
      ['direct', 'needs-config'],
      ['claude-code', 'unusable'],
      ['codex', 'missing']
    ]
  )
  // The reason travels verbatim: this file is not a second place that words failures.
  assert.equal(rows[2]?.reason, 'CLI exited with code 1')
  // A missing engine has nothing to quote - nobody said anything about it.
  assert.equal(rows[3]?.reason, undefined)
})

test('an engine the catalog called ready with no models is reported as needing setup', () => {
  // `usableEngines` refuses to start a turn on this engine, so calling it 可以使用 would describe an
  // engine the composer will not use. The section borrows that predicate rather than inventing one.
  const rows = engineSettingsRows({ engines: [engine({ id: 'pi', state: 'ready', models: [] })], knownClis: [] })
  assert.equal(rows[0]?.state, 'needs-config')
  assert.equal(anyEngineUsable(rows), false)
})

test('a CLI that is ready is not also reported missing', () => {
  const rows = engineSettingsRows({
    engines: [engine({ id: 'claude-code', name: 'Claude Code', version: '1.2.3' })],
    knownClis: ['claude-code', 'codex']
  })
  assert.deepEqual(
    rows.map((row) => [row.id, row.state]),
    [
      ['claude-code', 'ready'],
      ['codex', 'missing']
    ]
  )
  // The version is the one thing the search knows and the catalog would drop.
  assert.equal(rows[0]?.version, '1.2.3')
})

test('the same engine named twice is one row - the catalog wins over the unusable list', () => {
  const rows = engineSettingsRows({
    engines: [engine({ id: 'pi', name: 'pi', state: 'unavailable', reason: 'The pi runtime did not load.' })],
    unavailableEngines: [{ id: 'pi', name: 'pi', reason: 'stale second answer' }],
    knownClis: []
  })
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.state, 'unusable')
  assert.equal(rows[0]?.reason, 'The pi runtime did not load.')
})

test('no answer at all still lists the CLIs Aster looks for, all missing', () => {
  const rows = engineSettingsRows({})
  assert.deepEqual(rows.map((row) => row.id), [...KNOWN_CLI_ENGINES])
  assert.ok(rows.every((row) => row.state === 'missing'))
  assert.equal(anyEngineUsable(rows), false, 'the section must say no engine can run a turn')
})

test('an unusable entry with a blank reason still renders as unusable', () => {
  // A blank reason is a word the agent did not supply; dropping the row would lose the fact that the
  // engine was found, which is the half of the message that stops a pointless reinstall.
  const rows = engineSettingsRows({ engines: [], unavailableEngines: [{ id: 'codex', name: 'Codex', reason: '   ' }], knownClis: [] })
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.state, 'unusable')
  assert.equal(rows[0]?.reason, undefined)
})

test('a CLI that was never found reaches the section as missing, not unusable', async () => {
  // The seam that made `missing` unreachable: `unusableEngines` used to pass every
  // `available === false` row through, and the not-found row is one of those. Its input is the real
  // probe output here, not a hand-built array - the hand-built arrays above stayed green throughout.
  forgetCliEngines()
  const launches = await detectCliEngines({
    env: { PATH: 'C:\\nothing-here', PATHEXT: '.EXE' },
    platform: 'win32',
    exists: () => false
  })
  const unavailable = unusableEngines(launches)
  assert.deepEqual(unavailable, [], 'a CLI Aster never found was never probed, so nothing about it can be unusable')
  const rows = engineSettingsRows({ unavailableEngines: unavailable })
  assert.deepEqual(rows.map((row) => row.id), [...KNOWN_CLI_ENGINES])
  assert.ok(rows.every((row) => row.state === 'missing'), 'not found anywhere is the missing row')
  assert.ok(rows.every((row) => row.reason === undefined), 'missing carries no reason: nothing said anything')
  forgetCliEngines()
})

test('a CLI that was found and failed is the only thing that reads as unusable', async () => {
  forgetCliEngines()
  const launches = await detectCliEngines({
    env: { PATH: 'C:\\mock', PATHEXT: '.EXE' },
    platform: 'win32',
    exists: (path) => path.toLowerCase().endsWith('claude.exe'),
    run: async () => ({ ok: false, stdout: '', stderr: 'boom', code: 7, durationMs: 12 })
  })
  const unavailable = unusableEngines(launches)
  assert.equal(unavailable.length, 1)
  assert.equal(unavailable[0]?.id, CLAUDE_ENGINE)
  assert.equal(unavailable[0]?.failure, 'exit')
  assert.match(unavailable[0]?.reason ?? '', /exited with 7/)
  const rows = engineSettingsRows({ unavailableEngines: unavailable })
  assert.equal(rows.find((row) => row.id === CLAUDE_ENGINE)?.state, 'unusable')
  assert.equal(rows.find((row) => row.id === CODEX_ENGINE)?.state, 'missing', 'the other CLI was not found and is still missing')
  assert.ok(rows.every((row) => row.reason !== 'not installed'), 'the not-found sentence must not come back as a reason')
  forgetCliEngines()
})
