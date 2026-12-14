/**
 * C25: one listener per webRequest event, per session - and this is the table that says who owns each.
 *
 * Electron keeps **one** listener per webRequest event. A second registration does not add to the first;
 * it replaces it, silently, and the first module is never told. Two of those have already been paid for:
 * the ad blocker's `forget` stops running when someone takes `onCompleted`, and media sniffing stops
 * working when someone takes `onResponseStarted` (media-sniffer only guards itself: `if
 * (this.sessions.has(session)) return`).
 *
 * Occupancy after #151 cut 2 (2026-12-14; line numbers drift, the module is the fact):
 *
 *   event                 module                    what it does
 *   onBeforeSendHeaders   src/main/net.ts           identity headers + extension rules + built-in blocker
 *   onHeadersReceived     src/main/net.ts           extension response-header rules
 *   onBeforeRequest       src/main/net.ts           frame URL bookkeeping + built-in blocker
 *   onCompleted           src/main/net.ts           extension rules `forget`
 *   onErrorOccurred       src/main/net.ts           extension rules `forget`
 *   onResponseStarted     src/main/media-sniffer.ts media sniffing (browsing session only)
 *
 * What this gate does not prove, said out loud so nobody reads more into a green:
 *   - that each session actually gets every listener (that is `handlerGaps` in session-partition: a new
 *     partition installed with half of them is a different failure, and a text scan cannot see it);
 *   - that one module does not register the same event twice (a module-local replacement is invisible
 *     here, and invisible to Electron's callers as well);
 *   - that a listener registered through a variable, `apply(session)` or a helper in another module is
 *     seen at all - this matches `.webRequest.onXxx(` in source, nothing else.
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { codeOnly } from './support/source-window.js'

const ROOT = path.resolve(process.env.ASTER_REPO_ROOT ?? process.cwd())
const SRC = path.join(ROOT, 'src')

/**
 * The scan floor. Six events, all taken, on main - so a scan that sees fewer than six is not reporting
 * "no conflict", it is reporting that it stopped seeing the tree. A gate that can only say "no conflict"
 * is the假绿 this repository has paid for more than once.
 */
const EXPECTED_LISTENERS = 6

const walk = (dir: string): string[] => {
  const out: string[] = []
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) out.push(...walk(full))
    else if (/\.tsx?$/.test(entry)) out.push(full)
  }
  return out
}

/**
 * Comments are stripped before scanning, because the modules that *explain* why they do not touch
 * webRequest must be allowed to say the word. Without this the gate punishes documentation.
 */
const stripComments = (text: string): string =>
  codeOnly(text)

const relative = (file: string): string => path.relative(ROOT, file).split(path.sep).join('/')

test('C25: every webRequest event is registered by exactly one module, and the scan sees all six', (t) => {
  const owners = new Map<string, Map<string, number>>()
  let listeners = 0
  for (const file of walk(SRC)) {
    const source = stripComments(readFileSync(file, 'utf8'))
    for (const match of source.matchAll(/\.webRequest\.(on[A-Z][A-Za-z]*)\s*\(/g)) {
      const event = match[1]
      const line = source.slice(0, match.index).split('\n').length
      const seen = owners.get(event) ?? new Map<string, number>()
      seen.set(relative(file), (seen.get(relative(file)) ?? 0) + 1)
      owners.set(event, seen)
      listeners += 1
      assert.ok(line > 0)
    }
  }

  const single = [...owners.values()].filter((files) => files.size === 1).length
  // Printed for scripts/inject-check.mjs: the gate's own numbers, quoted rather than recomputed.
  t.diagnostic(`webrequest-owners: listeners=${listeners} events=${owners.size} single-owner=${single}`)

  // Positive control first: with the tree in an unexpected state, "no event has two owners" is a
  // statement about an empty map.
  assert.ok(
    listeners >= EXPECTED_LISTENERS,
    `the scan found ${listeners} webRequest listener(s) under ${SRC}, expected at least ${EXPECTED_LISTENERS}. ` +
      'Either listeners moved out of src/ or this scan stopped matching them; both make every line below say nothing.'
  )

  const conflicts: string[] = []
  for (const [event, files] of [...owners].sort(([a], [b]) => a.localeCompare(b))) {
    if (files.size > 1) {
      const who = [...files.keys()].sort().map((file) => `${file}${(files.get(file) ?? 0) > 1 ? ` (${files.get(file)}x)` : ''}`)
      conflicts.push(`${event} is registered by ${who.join(' and ')} - the second replaces the first`)
    }
  }
  assert.deepEqual(
    conflicts,
    [],
    'a webRequest event can only have one listener; the one registered second silently wins'
  )

  // A named event count, so the table in this file's header cannot drift away from the code unnoticed.
  assert.deepEqual(
    [...owners.keys()].sort(),
    ['onBeforeRequest', 'onBeforeSendHeaders', 'onCompleted', 'onErrorOccurred', 'onHeadersReceived', 'onResponseStarted'],
    'the set of registered webRequest events changed; update the occupancy table in this file'
  )
})
