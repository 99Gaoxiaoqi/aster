/**
 * @kind regression
 *
 * The order of `bootstrap()` is a contract that had no check at all.
 *
 * Measured 2026-12-12 (#92 / B2): moving `registerIpc()` from the end of `bootstrap` to its first statement,
 * ahead of every store construction, left the suite green - 233 of 233. The 35 files that read `index.ts`
 * all assert *what is written in it*, none asserts *the order it runs in*. That is how a reordering lands
 * silently, and it is the same shape as the `#102 newtab` 500: a green suite says nothing about a move.
 *
 * So this file pins the pairs whose order is a fact, not a style choice. Each one has a stated reason and
 * each one was checked by swapping the two statements and watching this file go red.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const readIndex = (): string => {
  const root = process.env.ASTER_REPO_ROOT
  if (root === undefined || root === '') throw new Error('ASTER_REPO_ROOT is not set')
  return readFileSync(join(root, 'src', 'main', 'index.ts'), 'utf8')
}

/** The body of `bootstrap()`, by brace matching: the file has other functions with their own braces. */
const bootstrapBody = (source: string): string => {
  const lines = source.split(/\r?\n/)
  const start = lines.findIndex((line) => line.includes('async function bootstrap('))
  assert.ok(start >= 0, 'async function bootstrap( was not found - this check is stale')
  let depth = 0
  let begun = false
  for (let i = start; i < lines.length; i++) {
    for (const character of lines[i]) {
      if (character === '{') {
        depth += 1
        begun = true
      } else if (character === '}') {
        depth -= 1
        if (begun && depth === 0) return lines.slice(start, i + 1).join('\n')
      }
    }
  }
  throw new Error('bootstrap() has no closing brace')
}

const order = (body: string, first: string, second: string): void => {
  const a = body.indexOf(first)
  const b = body.indexOf(second)
  assert.ok(a >= 0, `"${first}" is gone from bootstrap - this check is stale, not passing`)
  assert.ok(b >= 0, `"${second}" is gone from bootstrap - this check is stale, not passing`)
  assert.ok(
    a < b,
    `bootstrap runs "${second}" before "${first}" (offsets ${b} < ${a}); the two are ordered by contract, see the head of this file`
  )
}

test('the session can answer aster:// before anything asks it to download', () => {
  // A will-download listener on a session whose protocol handler is not installed yet is a download
  // whose page came from the fallback: the reply would be a 404 the person sees as a broken file.
  order(bootstrapBody(readIndex()), 'installInternalProtocols(electronSession.defaultSession)', 'downloadRuntime.installListener(')
})

test('every IPC handler is registered after the stores it reads exist', () => {
  // Handlers reach their stores through getters, so registering early does not throw - it simply answers
  // with the null of that moment until bootstrap finishes. That is a quiet wrong answer, not a crash.
  const body = bootstrapBody(readIndex())
  const register = body.indexOf('registerIpc()')
  assert.ok(register >= 0, 'registerIpc() is gone from bootstrap - this check is stale')
  for (const construction of ['settings = new SettingsStore()', 'downloads = downloadStore', 'mediaManager = new MediaManager({']) {
    const at = body.indexOf(construction)
    assert.ok(at >= 0, `"${construction}" is gone from bootstrap - this check is stale`)
    assert.ok(at < register, `registerIpc() runs before "${construction}"; the handlers would read a null store`)
  }
})

test('the activity runtime starts before the remote bridge, which reports on it', () => {
  // The remote bridge publishes status that includes the activity runtime's observer; starting it later
  // means the first status a remote caller sees is one where the observer has not been started.
  order(bootstrapBody(readIndex()), 'activityRuntime.start()', 'remote.start()')
})
