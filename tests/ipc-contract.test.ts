/**
 * @kind detection
 *
 * The IPC contract is only worth having if it cannot drift again. These tests read the two real files and insist
 * that every channel in the contract is (a) invoked by the preload and (b) handled by the main process.
 *
 * This is the gate that would have caught tonight's two failures:
 *
 *   `search.suggest`   the bridge named a channel the preload never exposed. The contract did not exist, so
 *                      nothing compared the name in the bridge with the name in the preload.
 *   the settings batch  preload hand-wrote its own shapes, so the fact that main returned `language` was
 *                      invisible on the side that consumed it.
 *
 * The reverse direction (every invoked channel is in the contract) is deliberately NOT a blanket rule: 100-odd
 * channels are not in scope yet, and a gate that reds on all of them would be switched off within a day.
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'

const PRELOAD = 'src/preload/index.ts'
const MAIN = 'src/main/index.ts'
const CONTRACT = 'src/shared/ipc.ts'

/**
 * Where a handler may live: the composition root, or one file per family under `src/main/ipc/`.
 * A list that only knew about `index.ts` would stop covering a family the moment it was extracted, and
 * the extraction would look like a passing test.
 */
const handlerSources = (): string[] => {
  const files = [MAIN]
  try {
    for (const name of readdirSync('src/main/ipc')) if (name.endsWith('.ts')) files.push(`src/main/ipc/${name}`)
  } catch {
    // No family directory yet.
  }
  return files.map((file) => readFileSync(file, 'utf8'))
}

/** The channel names the contract declares, read from the source rather than a hand-kept list. */
const contractChannels = (): string[] => {
  const source = readFileSync(CONTRACT, 'utf8')
  const body = source.slice(source.indexOf('export interface IpcContract'))
  return [...body.matchAll(/^\s*'(aster:[^']+)':/gm)].map((match) => match[1] ?? '').filter((name) => name !== '')
}

test('the contract declares channels, and the reader found them', () => {
  const channels = contractChannels()
  // A scanner that matched nothing would make every assertion below vacuously true.
  assert.ok(channels.length >= 11, `expected the settings and batch channels, found ${channels.length}`)
  assert.ok(channels.every((name) => name.startsWith('aster:')), 'every channel starts with the app prefix')
})

test('every contract channel is invoked by the preload', () => {
  const source = readFileSync(PRELOAD, 'utf8')
  const missing = contractChannels().filter((name) => !source.includes(`invoke('${name}'`))
  assert.deepEqual(missing, [], 'these channels are in the contract but the preload never invokes them')
})

test('every contract channel has a handler in the main process', () => {
  const sources = handlerSources()
  const missing = contractChannels().filter((name) => !sources.some((source) => source.includes(`handleIpc('${name}'`)))
  assert.deepEqual(missing, [], 'these channels are in the contract but nothing serves them')
})

/**
 * The channels this contract is responsible for. If a new one appears in the preload under these prefixes and is
 * not in the contract, the next reader has no idea whether it is covered or forgotten.
 */
const SCOPE = /^aster:(suggest|site|sleep|preview|cpu|agent|mcp|app|tabs|layout|groups|bookmarks|downloads|skills):/

/**
 * Channels inside those prefixes that are deliberately not in the contract, each with the reason.
 *
 * Both have a handler and a caller, so they would pass the forward checks trivially - what they lack is a
 * return shape anybody has written down. `agent:prompt` is untyped on both sides; `update:check` returns a
 * union whose success branch I have not read to the end. A guessed entry would be worse than a gap, because the
 * gap is visible here and a guess is not.
 */
const NOT_IN_CONTRACT: ReadonlyArray<{ channel: string; why: string }> = [
  { channel: 'aster:agent:prompt', why: 'no declared return type on either side; the caller ignores the value' },
  { channel: 'aster:update:check', why: 'returns a union whose success branch is not written down yet' }
]

test('no channel in scope is left outside the contract', () => {
  const declared = new Set(contractChannels())
  const excused = new Set(NOT_IN_CONTRACT.map((entry) => entry.channel))
  const source = readFileSync(PRELOAD, 'utf8')
  const invoked = [...source.matchAll(/invoke\('(aster:[^']+)'/g)].map((match) => match[1] ?? '')
  const strays = [...new Set(invoked.filter((name) => SCOPE.test(name) && !declared.has(name) && !excused.has(name)))]
  assert.deepEqual(strays, [], 'these channels exist in the preload but not in the contract')
})

// An excuse for a channel that no longer exists is a stale exception, and stale exceptions are how a gate
// starts reporting on things that are not there.
test('every exception names a channel the preload actually invokes', () => {
  const source = readFileSync(PRELOAD, 'utf8')
  for (const entry of NOT_IN_CONTRACT) {
    assert.ok(source.includes(`invoke('${entry.channel}'`), `${entry.channel} is excused but no longer invoked`)
    assert.ok(entry.why.trim().split(/\s+/).length >= 6, `${entry.channel}: the exception needs a real reason`)
  }
})
