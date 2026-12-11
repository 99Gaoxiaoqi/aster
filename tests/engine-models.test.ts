/**
 * @kind detection
 *
 * `settings.engineModels` is a menu tag, and three of its properties are the kind that fail silently:
 *
 * 1. **A file from before this existed reads back as `{}` and `''`, not `undefined`.** Written as a
 *    `missing` case below because the two look identical in the app and differ on disk: `undefined`
 *    means the next real write has no previous value to merge with, and "never switched" becomes two
 *    states. `''` is the default engine's "nobody chose", so new chats keep inheriting.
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
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after } from 'node:test'

import {
  DEFAULT_ENGINE_MODELS,
  rememberEngineSwitch,
  sanitizeDefaultEngine,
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
const recorder = (start: EngineModelMap = {}, startDefault = '') => {
  let map = { ...start }
  let defaultEngine = startDefault
  const writes: Array<{ engineId: string; model: string }> = []
  let published = 0
  return {
    engine: {
      current: () => ({ defaultEngine, engineModels: { ...map } }),
      record: (engineId: string, model: string) => {
        writes.push({ engineId, model })
        map = withEngineModel(map, engineId, model)
        defaultEngine = engineId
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
    },
    get defaultEngine() {
      return defaultEngine
    }
  }
}

test('an install that never switched has the empty map, and {} is what it reads back as', () => {
  assert.deepEqual(DEFAULT_ENGINE_MODELS, {})
  const { value, report } = readSettings({})
  assert.deepEqual(value.engineModels, {})
  assert.equal(value.defaultEngine, '')
  // Missing is normal for an older file, not a repair: reporting it would make every upgrade noisy.
  assert.ok(report.missing.includes('engineModels'))
  assert.ok(report.missing.includes('defaultEngine'))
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
    engine: host.engine,
    publish: host.publish
  })
  assert.equal(state?.engineId, 'pi')
  assert.deepEqual(host.writes, [{ engineId: 'pi', model: 'gpt-4.1-mini' }])
  assert.equal(host.defaultEngine, 'pi')
  assert.equal(host.published, 1)
})

test('a switch that throws records nothing - the click is not the event', async () => {
  const host = recorder({ pi: 'kept' }, 'pi')
  await assert.rejects(
    rememberEngineSwitch({
      run: async () => {
        throw new Error('Stop the current reply before switching engines.')
      },
      engine: host.engine,
      publish: host.publish
    }),
    /Stop the current reply/
  )
  assert.deepEqual(host.writes, [], 'a refused switch must not leave a last-used pair behind')
  assert.equal(host.published, 0)
  assert.deepEqual(host.map, { pi: 'kept' })
  assert.equal(host.defaultEngine, 'pi', 'a refused switch must not move the global default')
})

test('the pair already on disk is not written again', async () => {
  const host = recorder({ pi: 'gpt-4.1-mini' }, 'pi')
  await rememberEngineSwitch({
    run: async () => stateWith({ engineId: 'pi', model: 'gpt-4.1-mini' }),
    engine: host.engine,
    publish: host.publish
  })
  assert.deepEqual(host.writes, [])
  assert.equal(host.published, 0)
})

test('a pair whose map entry matches still writes when the default engine was never chosen', async () => {
  // The old skip compared the map alone. Without this case, upgrading and pressing the engine the
  // chat already runs would look like "nothing happened": no write, and `''` would stay on disk.
  const host = recorder({ pi: 'gpt-4.1-mini' }, '')
  await rememberEngineSwitch({
    run: async () => stateWith({ engineId: 'pi', model: 'gpt-4.1-mini' }),
    engine: host.engine,
    publish: host.publish
  })
  assert.deepEqual(host.writes, [{ engineId: 'pi', model: 'gpt-4.1-mini' }])
  assert.equal(host.defaultEngine, 'pi')
  assert.equal(host.published, 1)
})

test('a refused switch leaves settings.json byte-identical', async () => {
  const file = fresh()
  const store = new SettingsStore(file)
  store.rememberEngine('pi', 'gpt-4.1-mini')
  const before = readFileSync(file)
  let published = 0
  await assert.rejects(
    rememberEngineSwitch({
      run: async () => {
        throw new Error('That engine is not available.')
      },
      engine: {
        current: () => ({ defaultEngine: store.getDefaultEngine(), engineModels: store.getEngineModels() }),
        record: (engineId, model) => store.rememberEngine(engineId, model)
      },
      publish: () => {
        published++
      }
    }),
    /not available/
  )
  // Bytes, not the in-memory value: a half-written or rewritten file is the failure this rules out.
  assert.deepEqual(readFileSync(file), before)
  assert.equal(published, 0)
  assert.equal(store.getDefaultEngine(), 'pi')
  assert.deepEqual(store.getEngineModels(), { pi: 'gpt-4.1-mini' })
})

test('a switch that only changes effort leaves settings.json byte-identical', async () => {
  // Effort lives on the chat (`chat.effort`), not in this file. An effort-only switch comes back with
  // the same engine and model, so there is nothing to record - and rewriting the file anyway would
  // make "settings moved while I only changed the thinking level" true.
  const file = fresh()
  const store = new SettingsStore(file)
  store.rememberEngine('claude-code', 'sonnet')
  const before = readFileSync(file)
  let published = 0
  await rememberEngineSwitch({
    run: async () => stateWith({ engineId: 'claude-code', model: 'sonnet' }),
    engine: {
      current: () => ({ defaultEngine: store.getDefaultEngine(), engineModels: store.getEngineModels() }),
      record: (engineId, model) => store.rememberEngine(engineId, model)
    },
    publish: () => {
      published++
    }
  })
  assert.deepEqual(readFileSync(file), before)
  assert.equal(published, 0)
})

test('a switch that produced no pair (no engine chosen yet) records nothing', async () => {
  const host = recorder()
  await rememberEngineSwitch({ run: async () => stateWith({}), engine: host.engine, publish: host.publish })
  assert.deepEqual(host.writes, [])
  assert.equal(host.published, 0)
})

test('the default engine goes through the same string rule as every other stored id', () => {
  assert.equal(sanitizeDefaultEngine('  claude-code  '), 'claude-code')
  assert.equal(sanitizeDefaultEngine(''), '')
  for (const raw of [null, undefined, 3, true, [], {}]) assert.equal(sanitizeDefaultEngine(raw), '')
  assert.equal(sanitizeDefaultEngine('x'.repeat(500)).length, 200)
})

test('the store writes both fields to disk in one call and leaves the rest of the file alone', () => {
  const file = fresh()
  const store = new SettingsStore(file)
  store.patch({ agentTabLimit: 7 })

  store.rememberEngine('pi', 'gpt-4.1-mini')
  store.rememberEngine('claude-code', 'sonnet')

  // A second store reads the file the first one wrote; this is the on-disk claim, not a field read.
  const reopened = new SettingsStore(file)
  assert.deepEqual(reopened.getEngineModels(), { pi: 'gpt-4.1-mini', 'claude-code': 'sonnet' })
  assert.equal(reopened.getDefaultEngine(), 'claude-code')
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
  assert.equal(store.getDefaultEngine(), '')
  // The premise of the test is a file that exists; a store that silently started from defaults would
  // also report {}, so the value beside it is asserted too.
  assert.ok(existsSync(file))
  assert.equal(store.get().agentTabLimit, 9)
})
