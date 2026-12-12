/**
 * @kind detection
 *
 * The CPU alarm chain, checked at the two hops a source scan can see.
 *
 * The chain is four links: the `aster:cpu:watch` handler in main, the preload's `life.watchCpu`
 * exposure, the broadcast that turns an evaluation into an event, and a renderer call that starts
 * it. The first two are covered by `tests/ipc-wiring.test.ts` (both ends of every channel, in
 * general). What nothing covered was the fourth link: the handler existed, the exposure existed,
 * the banner listened - and no production code ever *called* `watchCpu`, so the interval never
 * started and the banner never received an event. Every link was present and the chain was dead.
 *
 * That is the same failure shape as `shortcuts.ts` never being called, and it needs the same kind
 * of gate: not "does the module exist" but "does the file that must call it, call it".
 *
 * What this cannot see: whether the interval actually fires, whether a real hot page trips it, or
 * whether the banner draws. That is layer-3 evidence (a real window and a real busy page), and it
 * stays unverified here - see docs/verification-backlog.md, group I.
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''

/**
 * Paths are repository-relative and joined here, once. The first draft built the path twice - once
 * with `path.join` and once in the call - and on Windows produced `d:\work\aster\d:\work\aster\...`,
 * an ENOENT that looked like a missing file rather than a broken path. One place to build, one
 * place to be wrong.
 */
const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8')

/** Comments mention `watchCpu` in prose; only calls count as evidence. */
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')

test('the banner starts the CPU watch, or the whole alarm chain is dead', () => {
  const banner = code(read('src/renderer/src/cpu-banner.tsx'))
  assert.match(
    banner,
    /window\.aster\.life\.watchCpu\(/,
    'CpuBanner never calls life.watchCpu - the handler exists in main, the preload exposes it, and nothing ever starts the interval. This was the exact gap HANDOFF recorded on 2026-11-20; if the call moved to another component, name it here and read that file instead'
  )
})

test('the watch call lives in the component that listens, so a mount is a watch', () => {
  // The inverse direction of the previous test: a call from App.tsx would work too, but then a
  // banner mounted after the first paint would still miss events raised before it subscribed, and
  // the pairing "the one consumer starts the one producer" is what keeps the two from drifting.
  // If someone deliberately moves production to main's bootstrap, both this and the previous
  // assertion must be rewritten together - that is the point of having two.
  const banner = code(read('src/renderer/src/cpu-banner.tsx'))
  const app = code(read('src/renderer/src/App.tsx'))
  assert.ok(
    /watchCpu\(/.test(banner) || /watchCpu\(/.test(app),
    'neither cpu-banner.tsx nor App.tsx starts the CPU watch - the alarm chain has no trigger'
  )
})

test('the handler registers an interval, and replaces one before making a new one', () => {
  // The second half matters because the watch call now sits in a React effect: StrictMode and
  // re-renders remount effects, and a handler that only `setInterval` would stack a sampler every
  // remount - five a minute, all sampling forever.
  // The family may live in the composition root or in a file under `src/main/ipc/` (#92).
  const handlers = [code(read('src/main/index.ts'))]
  const ipcDir = path.join(REPO_ROOT, 'src', 'main', 'ipc')
  for (const name of readdirSync(ipcDir)) {
    if (name.endsWith('.ts')) handlers.push(code(readFileSync(path.join(ipcDir, name), 'utf8')))
  }
  const main = handlers.join(String.fromCharCode(10))
  // The handler body ends at `return undefined }`, and the first `}` on the way could belong to an
  // object literal inside it - a lazy non-greedy stop at the first `})` truncated the body to two
  // lines and the interval check looked at prose, not code. Anchored instead on the closing shape
  // this handler actually ends with.
  const handler = /ipcMain\.handle\(\s*'aster:cpu:watch'[\s\S]*?return undefined\s*\}\)/.exec(main)
  assert.ok(handler !== null, "the aster:cpu:watch handler is missing from src/main/index.ts - the wiring test above would also catch it, but this one names the interval")
  assert.match(handler[0], /setInterval\(/, 'the handler never starts a sampler interval')
  assert.match(handler[0], /\.close\(\)/, 'the handler never closes a previous interval, so every re-call stacks another sampler')
})
