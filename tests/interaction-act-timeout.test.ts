/**
 * C22: a tool that never answers is reported as timed out, and the round keeps its stop button.
 *
 * The design's A3 says observe/act/expect each return a judgment inside a ceiling. The failure this
 * guards against is not "a slow page" - it is a page call awaited with no deadline at all, which holds
 * the whole run and leaves `stop` nothing to interrupt, because the tool call never returns to the loop
 * that could cancel it.
 *
 * Three claims, and they fail differently:
 *
 *   1. Behaviour: a dispatch that never settles comes back as `timedOut` with a next step, on the
 *      clock, rather than never coming back. Proved with mock timers, so the test costs milliseconds
 *      instead of ACT_TIMEOUT_MS.
 *   2. Structure: `observe` and `act` put their page call under their own ceiling. A helper nobody
 *      calls would pass (1) and fix nothing - this repository already ships "both cases use that bound"
 *      as a source assertion, for the same reason (tests/media-timeout-77.test.ts).
 *   3. A ratchet on the part of A3 that is still missing. Measured on 2026-12-12 (main eba45cd), four
 *      `await run(...)` calls in session.ts have no ceiling of their own: the three inside `watch()`
 *      (the settle window's counter reads) and the one inside `expect()`'s poll loop. A wedged renderer
 *      hangs those exactly as it would have hung `act`. That is a real hole, not a wording problem, and
 *      this test does not pretend otherwise: it counts the hole and makes any change to the count
 *      visible. Read the actual in the failure, then say what you did about it.
 *
 * Nothing here says anything about a real hung renderer: that is C7/C11's window work, not this.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { ACT_TIMEOUT_MS, Interaction, type ActAnswer } from '../src/main/interaction/session'

const ROOT = path.resolve(process.env.ASTER_REPO_ROOT ?? path.join(__dirname, '..', '..'))

/**
 * Page calls in session.ts that are awaited without a ceiling of their own.
 *
 * It was 4 on 2026-12-12 (`watch()` ×3, `expect()` ×1 - all measured, see #68): the settle window and
 * the expect poll had a ceiling for *stopping* and none for *waiting*, so a wedged renderer hung both
 * exactly as it would have hung `act`'s dispatch. They are bounded now, so this constant is 0 and any
 * `await run(` that comes back turns this test red.
 *
 * The count is the check, not an inventory: `await settleWithin(run(...), ms)` does not match, so a
 * page call with a deadline cannot be counted by accident.
 */
const UNBOUNDED_PAGE_CALLS = 0

/** A page that accepts the call and never answers it: no error, no value, no end. */
const silentPage = {
  getURL: () => 'https://example.test/',
  getTitle: () => 'example',
  executeJavaScriptInIsolatedWorld: () => new Promise<never>(() => undefined)
}

const noNetwork = () => ({
  available: false,
  reason: 'this test never reaches the network view',
  cursor: 0,
  entriesAfter: () => []
})

type PageHandle = Parameters<Interaction['act']>[1]

test('C22: a page that never answers comes back as timedOut, and says what to do next', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const interaction = new Interaction()
  const running = interaction.act(1, silentPage as unknown as PageHandle, { ref: 'r1', action: 'click' }, noNetwork)

  // The deadline is the only thing that can end this call. Advancing the mocked clock past it must be
  // enough; a real wait here would be the bug this test exists to catch.
  t.mock.timers.tick(ACT_TIMEOUT_MS)
  await new Promise<void>((resolve) => setImmediate(resolve))

  const outcome = await Promise.race([running, Promise.resolve('still-running' as const)])
  assert.notEqual(
    outcome,
    'still-running',
    'act never returned: a dispatched action with no deadline would hold the round open and stop could not run'
  )
  const answer = outcome as ActAnswer
  assert.equal(answer.timedOut, true)
  assert.equal(answer.effect, 'unknown', 'a dispatch we could not observe is unknown, not "no effect"')
  assert.equal(answer.delivery, 'dispatched')
  assert.ok((answer.detail ?? '').length > 0, 'a timeout has to carry the next step, not only the fact')
})

/** Class members are indented two spaces; a body ends where the next member starts. */
const memberBody = (source: string, signature: string): string | undefined => {
  const start = source.indexOf(signature)
  if (start < 0) return undefined
  const next = /\n {2}(?:async |private |readonly |forget\(|[a-zA-Z]+\()/g
  next.lastIndex = start + signature.length
  const end = next.exec(source)
  return source.slice(start, end === null ? undefined : end.index)
}

test('C22: observe and act run their page call under their own ceiling', () => {
  const source = readFileSync(path.join(ROOT, 'src/main/interaction/session.ts'), 'utf8')
  const expected: [string, string][] = [
    ['async observe(', 'OBSERVE_TIMEOUT_MS'],
    ['async act(', 'ACT_TIMEOUT_MS']
  ]
  const problems: string[] = []
  for (const [signature, ceiling] of expected) {
    const body = memberBody(source, signature)
    if (body === undefined) {
      problems.push(`${signature} was not found in session.ts`)
      continue
    }
    if (!/\bsettleWithin\(/.test(body)) problems.push(`${signature} does not go through settleWithin`)
    if (!new RegExp(`\\b${ceiling}\\b`).test(body)) problems.push(`${signature} never passes ${ceiling}`)
  }
  assert.deepEqual(problems, [], 'a tool without a ceiling is the hang this test is about')
})

test('C22: no page call in session.ts is awaited without a ceiling', (t) => {
  const source = readFileSync(path.join(ROOT, 'src/main/interaction/session.ts'), 'utf8')
  const lines = source.split('\n')
  const unbounded = lines
    .map((line, index) => ({ line, at: index + 1 }))
    .filter(({ line }) => /await run\(/.test(line))
    .map(({ at }) => at)
  // Printed so scripts/inject-check.mjs can quote the count in its one-line reading, instead of
  // measuring the same thing a second time in a second place.
  t.diagnostic(`act-timeout: unbounded=${unbounded.length} at=${unbounded.join(',')}`)
  assert.equal(
    unbounded.length,
    UNBOUNDED_PAGE_CALLS,
    `page calls with no ceiling changed: ${unbounded.length} (${unbounded.map((at) => `:${at}`).join(', ')}). ` +
      'Wrapping one is a fix - lower the constant. Adding one is a new hang - wrap it, or say why in this file.'
  )
})
