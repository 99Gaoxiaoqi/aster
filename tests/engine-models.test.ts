/**
 * @kind detection
 *
 * `settings.engineModels` is a menu tag, and three of its properties are the kind that fail silently:
 *
 * 1. **A file from before this existed reads back as `{}`, not `undefined`.** Written as a `missing`
 *    case below because the two look identical in the app and differ on disk: `undefined` means the
 *    next real write has no previous map to merge with, and "never switched" becomes two states.
 * 2. **Nothing is recorded when the switch does not happen.** The write sits after the switch's own
 *    answer, so a refusal (a reply is running, the engine is not ready, the model is gone) leaves the
 *    file alone. A test that only exercised the success path would pass with the write on the click.
 * 3. **A pair that is already recorded is not rewritten.** Not a performance claim: a write per visit
 *    to a menu that changed nothing is how "settings moved while I did nothing" gets reported.
 *
 * The last-used pair is deliberately not what a chat runs on - that stays `chat.engineId + chat.model`.
 * Nothing here reads the engine catalog, so a stale engine id is a key nobody draws, not an error.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'

import {
  DEFAULT_ENGINE_MODELS,
  rememberEngineSwitch,
  sanitizeEngineModels,
  withEngineModel
} from '../src/main/engine-models'
import { SettingsStore } from '../src/main/settings-store'
import { readSettings } from '../src/main/settings-schema'
import type { AgentState, EngineModelMap } from '../src/shared/types'

const createdDirs: string[] = []

const fresh = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aster-engine-models-'))
  createdDirs.push(dir)
  return path.join(dir, 'settings.json')
}

after(() => {
  for (const dir of createdDirs) {
    try {
      rmSync(dir, { recursive: true, force: true })
    } catch {
      // Litter, not a result.
    }
  }
})

/** The least a state needs to be read by the recorder; the rest of `AgentState` is not its business. */
const stateWith = (pair: { engineId?: string; model?: string }): AgentState =>
  ({
    status: 'idle',
    configured: true,
    providerLabel: '',
    model: pair.model ?? '',
    ...(pair.engineId === undefined ? {} : { engineId: pair.engineId }),
    messages: []
  }) as AgentState

/** A stand-in for the store, so a test can see whether it was written and with what. */
const recorder = (start: EngineModelMap = {}) => {
  let map = { ...start }
  const writes: Array<{ engineId: string; model: string }> = []
  let published = 0
  return {
    models: {
      current: () => ({ ...map }),
      record: (engineId: string, model: string) => {
        writes.push({ engineId, model })
        map = withEngineModel(map, engineId, model)
      }
    },
    writes,
    get published() {
      return published
    },
    publish: () => {
      published++
    },
    get map() {
      return map
    }
  }
}

test('an install that never switched has the empty map, and {} is what it reads back as', () => {
  assert.deepEqual(DEFAULT_ENGINE_MODELS, {})
  const { value, report } = readSettings({})
  assert.deepEqual(value.engineModels, {})
  // Missing is normal for an older file, not a repair: reporting it would make every upgrade noisy.
  assert.ok(report.missing.includes('engineModels'))
  assert.deepEqual(report.repaired, [])
})

test('the sanitizer keeps whole pairs, trims them, and drops half ones', () => {
  const kept = sanitizeEngineModels({
    pi: '  gpt-4.1-mini  ',
    'claude-code': 'sonnet',
    half: '',
    'no-model': 42,
    '  ': 'model-without-engine'
  })
  assert.deepEqual(kept, { pi: 'gpt-4.1-mini', 'claude-code': 'sonnet' })
})

test('a value that is not an object is the empty map, not a crash', () => {
  for (const raw of [null, undefined, [], 'pi', 3, true]) {
    assert.deepEqual(sanitizeEngineModels(raw), {}, `raw=${String(raw)}`)
  }
})

test('keys that would reach the prototype are not entries', () => {
  const kept = sanitizeEngineModels(JSON.parse('{"__proto__":"x","constructor":"y","pi":"m"}'))
  assert.deepEqual(Object.keys(kept), ['pi'])
  assert.equal({}.toString, Object.prototype.toString, 'the shared object was not touched')
})

test('one engine moves and the others stay', () => {
  const before = { pi: 'a', 'claude-code': 'b' }
  assert.deepEqual(withEngineModel(before, 'claude-code', 'c'), { pi: 'a', 'claude-code': 'c' })
  // The input is not mutated: the store replaces its map rather than editing the one a reader holds.
  assert.deepEqual(before, { pi: 'a', 'claude-code': 'b' })
})

test('a switch that answers records what it landed on, and publishes once', async () => {
  const host = recorder()
  const state = await rememberEngineSwitch({
    run: async () => stateWith({ engineId: 'pi', model: 'gpt-4.1-mini' }),
    models: host.models,
    publish: host.publish
  })
  assert.equal(state?.engineId, 'pi')
  assert.deepEqual(host.writes, [{ engineId: 'pi', model: 'gpt-4.1-mini' }])
  assert.equal(host.published, 1)
})

test('a switch that throws records nothing - the click is not the event', async () => {
  const host = recorder({ pi: 'kept' })
  await assert.rejects(
    rememberEngineSwitch({
      run: async () => {
        throw new Error('Stop the current reply before switching engines.')
      },
      models: host.models,
      publish: host.publish
    }),
    /Stop the current reply/
  )
  assert.deepEqual(host.writes, [], 'a refused switch must not leave a last-used pair behind')
  assert.equal(host.published, 0)
  assert.deepEqual(host.map, { pi: 'kept' })
})

test('the pair already on disk is not written again', async () => {
  const host = recorder({ pi: 'gpt-4.1-mini' })
  await rememberEngineSwitch({
    run: async () => stateWith({ engineId: 'pi', model: 'gpt-4.1-mini' }),
    models: host.models,
    publish: host.publish
  })
  assert.deepEqual(host.writes, [])
  assert.equal(host.published, 0)
})

test('a switch that produced no pair (no engine chosen yet) records nothing', async () => {
  const host = recorder()
  await rememberEngineSwitch({ run: async () => stateWith({}), models: host.models, publish: host.publish })
  assert.deepEqual(host.writes, [])
  assert.equal(host.published, 0)
})

test('the store writes the map to disk and leaves the rest of the file alone', () => {
  const file = fresh()
  const store = new SettingsStore(file)
  store.patch({ agentTabLimit: 7 })

  store.setEngineModel('pi', 'gpt-4.1-mini')
  store.setEngineModel('claude-code', 'sonnet')

  // A second store reads the file the first one wrote; this is the on-disk claim, not a field read.
  const reopened = new SettingsStore(file)
  assert.deepEqual(reopened.getEngineModels(), { pi: 'gpt-4.1-mini', 'claude-code': 'sonnet' })
  assert.equal(reopened.get().agentTabLimit, 7)
})

test('a settings file written before engineModels existed reads back as {} through the store', () => {
  const file = fresh()
  writeFileSync(
    file,
    JSON.stringify({ provider: { model: 'gpt-4.1-mini' }, agentTabLimit: 9 }),
    { encoding: 'utf8', mode: 0o600 }
  )
  const store = new SettingsStore(file)
  assert.deepEqual(store.getEngineModels(), {})
  // The premise of the test is a file that exists; a store that silently started from defaults would
  // also report {}, so the value beside it is asserted too.
  assert.ok(existsSync(file))
  assert.equal(store.get().agentTabLimit, 9)
})
