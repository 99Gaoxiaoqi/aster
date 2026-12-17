// A handler that delegates through `browser?.` can turn a value into `undefined`.
//
// Why that matters enough to be a gate: `undefined` reaches the renderer looking exactly like a normal answer. A
// caller that writes `const tab = await activate(id)` and reads `tab.url` cannot tell "the manager is not up yet"
// - a state worth handling - from "the method or channel name is wrong" - a defect. Normalising at the handler
// boundary keeps the contract at two states: a value, or null.
//
// The criterion is Noel's, and it is two conditions rather than one:
//
//   1. the body delegates through `browser?.`, and
//   2. the method it calls declares a return type that is not `void`.
//
// A text-only rule ("no `?? null` means a violation") flags `closeTab`, `goBack`, `reload` and every other void
// method, where `undefined` is the correct answer. The declared type asks the question that matters: *can this
// handler replace a value with `undefined`?*
//
// This started life as a script under scripts/. It is a test because a rule with no enforcement is a preference,
// and because the script was deleted with the night's scratch cleanup while the rule still had three open cases.
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { test } from 'node:test'

const MAIN = 'src/main/index.ts'

/**
 * Every file that may register a handler: the composition root plus one file per family under
 * `src/main/ipc/`. Reading only the root would quietly drop a family's channels from this rule the
 * moment they were extracted - and the KNOWN_GAPS list would go stale instead of shrinking.
 */
const handlerSource = (): string => {
  const sources = [readFileSync(MAIN, 'utf8')]
  for (const name of readdirSync('src/main/ipc')) {
    if (name.endsWith('.ts')) sources.push(readFileSync(`src/main/ipc/${name}`, 'utf8'))
  }
  return sources.join('\n')
}
const MANAGER = 'src/main/browser-manager.ts'

/**
 * Handlers that can still answer `undefined`, each with the one-line change that ends it.
 *
 * These are named rather than skipped. An unnamed gap is indistinguishable from a rule that does not work, and
 * the assertion below removes the other failure mode: an entry that stops being a violation must be deleted, so
 * the list cannot silently outlive its own reasons.
 */
const KNOWN_GAPS: ReadonlyArray<{ channel: string; method: string; fix: string }> = [
  { channel: 'aster:tabs:create', method: 'createTab', fix: 'browserFor(event)?.createTab(options) ?? null' },
  { channel: 'aster:tabs:activate', method: 'activate', fix: 'browserFor(event)?.activate(id) ?? null' },
  { channel: 'aster:tabs:navigate', method: 'navigate', fix: 'browserFor(event)?.navigate(id, input) ?? null' }
]

/** Method name → declared return type, read from the class that declares them. */
const returnTypes = (source: string): Map<string, string> => {
  const types = new Map<string, string>()
  const lines = source.split('\n')
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? ''
    if (line.trim().startsWith('//') || line.trim().startsWith('*')) continue
    const match = /^\s{2}(?:async\s+)?([a-zA-Z][a-zA-Z0-9]*)\([^)]*\)\s*:\s*([^{]+)\{/.exec(line)
    if (!match) continue
    const name = match[1]
    if (name === undefined) continue
    if (!types.has(name)) types.set(name, (match[2] ?? '').trim())
  }
  return types
}

interface Finding {
  channel: string
  method: string
  line: number
  why: string
}

/**
 * The rule itself, over two sources rather than over the repository, so the test below can run it on a synthetic
 * case where the answer is known.
 */
const unnormalised = (mainSource: string, managerSource: string): { found: Finding[]; examined: number } => {
  const types = returnTypes(managerSource)
  const found: Finding[] = []
  let examined = 0

  mainSource.split('\n').forEach((line, index) => {
    const match = /handleIpc\('(aster:[^']+)',\s*\[[^\]]*\],\s*\([^)]*\)\s*=>\s*(.+)/.exec(line)
    if (!match) return
    const channel = match[1] ?? ''
    const body = match[2] ?? ''
    examined += 1

    // The manager is either the process-wide primary (`browser?.`) or the sender's window
    // (`browserFor(event)?.`). Both can answer undefined when the app has no window yet.
    const call = /browser(?:For\([^)]*\))?\?\.([a-zA-Z][a-zA-Z0-9]*)\(/.exec(body)
    const method = call?.[1]
    if (method === undefined) return

    // The fallbacks come first: a handler that already normalises is not a finding, whatever the parser makes of
    // its method name. Checking the method first reported `aster:permission:list` (already `?? []`) as a
    // violation during development.
    if (/\?\?\s*undefined\b/.test(body)) {
      found.push({ channel, method, line: index + 1, why: '`?? undefined` changes nothing' })
      return
    }
    if (/ \?\? /.test(body)) return

    const declared = types.get(method)
    if (declared === undefined) {
      found.push({ channel, method, line: index + 1, why: 'no declaration found for this method' })
      return
    }
    if (declared === 'void') return

    found.push({ channel, method, line: index + 1, why: `${method}(): ${declared}` })
  })

  return { found, examined }
}

test('the reader finds the handlers it claims to check', () => {
  const { examined } = unnormalised(handlerSource(), readFileSync(MANAGER, 'utf8'))
  // A scan that read nothing must not look like a scan that found nothing: the version of this check that
  // reported "all clean" had matched zero handlers, because its regex ended in `$` without the `m` flag.
  assert.ok(examined >= 90, `only ${examined} handlers examined - the reader has drifted from the file`)
})

test('the rule can fail: a synthetic delegate with no fallback is reported, a void one is not', () => {
  const manager = [
    'export class Browser {',
    '  activate(id: number): TabInfo | null { return null }',
    '  closeTab(id: number): void { }',
    '}'
  ].join('\n')
  const main = [
    "handleIpc('aster:tabs:activate', ['shell'], (_e, id: number) => browser?.activate(id))",
    "handleIpc('aster:tabs:close', ['shell'], (_e, id: number) => browser?.closeTab(id))",
    "handleIpc('aster:tabs:list', ['shell'], () => browser?.listTabs() ?? [])"
  ].join('\n')

  const { found } = unnormalised(main, manager)
  assert.deepEqual(
    found.map((entry) => entry.channel),
    ['aster:tabs:activate'],
    'exactly the value-returning delegate without a fallback must be reported'
  )
})

test('no handler hands the renderer an undefined it could have called null', () => {
  const { found } = unnormalised(handlerSource(), readFileSync(MANAGER, 'utf8'))
  const known = new Set(KNOWN_GAPS.map((gap) => gap.channel))
  const unexpected = found.filter((entry) => !known.has(entry.channel))

  assert.deepEqual(
    unexpected.map((entry) => `${entry.channel} (${entry.why})`),
    [],
    'these handlers can answer undefined; add `?? null` at the handler, or name them in KNOWN_GAPS with a reason'
  )
})

test('every named gap is still a gap, and still has the same fix', () => {
  const { found } = unnormalised(handlerSource(), readFileSync(MANAGER, 'utf8'))
  const byChannel = new Map(found.map((entry) => [entry.channel, entry]))
  for (const gap of KNOWN_GAPS) {
    const live = byChannel.get(gap.channel)
    assert.ok(live !== undefined, `${gap.channel} no longer violates the rule - delete its entry from KNOWN_GAPS`)
    assert.equal(live.method, gap.method, `${gap.channel} now delegates to ${live.method}, so its recorded fix is stale`)
    assert.ok(gap.fix.includes('?? null'), `${gap.channel}: the recorded fix must say what to do`)
  }
})
