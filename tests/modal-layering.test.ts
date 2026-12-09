/**
 * @kind detection
 *
 * A modal drawn in the DOM sits **under** a `WebContentsView`, because that is a native layer above the
 * window's DOM. `v0.6.3` fixed this for the palette and the settings page by hiding the page while a
 * modal is open - but the flag driving that had two of the three modals in it.
 *
 * The shape is the day's recurring one: a list of things where one member is missing, and nothing fails.
 * 150 green tests could see `settingsOpen === true`; not one of them could see that the dialog was behind
 * a web page. So the check below is not "is the dialog visible" (that needs a window) - it is the part
 * that *is* decidable from source: **every modal-open flag the store declares must appear in the
 * expression that hides the page.**
 *
 * Red on the real tree when written: `providerOpen` opens the model dialog and was not in
 * `modalOpen = paletteOpen || settingsOpen`.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const APP = 'src/renderer/src/App.tsx'
const STORE = 'src/renderer/src/store.ts'

const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8')

/**
 * Every `*Open` flag in the store, classified. A modal must reach the layer fix; anything else must say
 * why it does not, so a new flag cannot arrive with neither.
 */
const FLAGS: Record<string, string> = {
  paletteOpen: 'modal: the command palette is a DOM overlay',
  settingsOpen: 'modal: the settings dialog is a DOM overlay',
  agentOpen: 'not modal: a side panel that shares the row with the page, so the page is not covered',
  chatListOpen: 'modal: the conversation list is a full-window overlay, so the page has to yield',
  firstRunOpen: 'modal: the first-run wizard is a fixed overlay over the page',
  extensionPromptOpen: 'modal: the extension permission card is a fixed overlay over the page',
  findOpen: 'not modal: the page has to stay visible while it is searched, so the bar takes its own row instead of hiding it'
}

const storeFlags = (source: string): string[] =>
  [...source.matchAll(/^\s{2}([a-zA-Z]+Open): boolean$/gm)].map((match) => match[1])

/** The right-hand side of the expression that decides whether the page is hidden. */
const modalExpression = (source: string): string | null => {
  const line = /const\s+modalOpen\s*=\s*([^\n]+)/.exec(source)
  return line === null ? null : line[1].trim()
}

/**
 * The text a flag may legitimately appear in: the expression itself, plus any shared collection it
 * references.
 *
 * The first version only read the expression, and that made a better design impossible: writing
 * `modalOpen = MODAL_FLAGS.some(open => state[open])` removes the whole "declaration and enumeration
 * drift apart" problem, and the gate called it "no flags here". A check that forbids the fix it exists
 * to encourage is worse than no check - so the haystack now includes the literal contents of any
 * SCREAMING_CASE collection the expression names.
 */
const withReferencedCollections = (expression: string, sources: string[]): string => {
  let haystack = expression
  for (const name of expression.match(/[A-Z][A-Z0-9_]{2,}/g) ?? []) {
    for (const source of sources) {
      const declaration = new RegExp(name + '\\s*=\\s*\\[[\\s\\S]*?\\]').exec(source)
      if (declaration !== null) haystack += ' ' + declaration[0]
    }
  }
  return haystack
}


test('every modal-open flag in the store hides the page while it is open', () => {
  const appSource = read(APP)
  const storeSource = read(STORE)
  const flags = storeFlags(storeSource)
  const expression = modalExpression(appSource)

  assert.ok(
    flags.length >= 3,
    'the store scan found ' + flags.length + ' *Open flags; if it stopped finding them, this check would pass by looking at nothing'
  )
  assert.ok(expression !== null, APP + ' no longer computes a modalOpen expression, so nothing hides the page')

  const unclassified = flags.filter((flag) => FLAGS[flag] === undefined)
  assert.deepEqual(unclassified, [], 'a new *Open flag arrived without saying whether it is a modal:\n  ' + unclassified.join('\n  '))

  // The expression may be written out or read from a shared collection; either way the flag names have
  // to be findable in it. A shared collection is the better shape - it removes the drift this check is
  // about - so it is explicitly allowed rather than punished.
  const haystack = withReferencedCollections(expression, [appSource, storeSource])
  const missing = flags.filter((flag) => FLAGS[flag].startsWith('modal:') && !haystack.includes(flag))

  assert.deepEqual(
    missing,
    [],
    'these modals render under the WebContentsView because the page is not hidden for them:\n' +
      missing.map((flag) => flag + ' (' + FLAGS[flag] + ')').join('\n  ')
  )
})

test('the layer fix is actually called, not just computed', () => {
  const app = read(APP)
  assert.match(app, /setPageHidden\(/, APP + ' computes modalOpen but never tells the main process to hide the page')
  assert.match(
    app,
    /setPageHidden\(pageHidden\)/,
    'the derived value must be what is passed to setPageHidden, or the two drift apart silently'
  )
  // Since #7 the hidden state is not "a modal is open" but "something is over the page": the address
  // bar's dropdowns live in local state, so the store carries a count of them. Since #35 a settings or
  // palette screen is prepared first: the page stays visible until that surface has painted.
  assert.match(app, /const screenOpen = useShell\(\(state\) => state\.settingsOpen \|\| state\.paletteOpen\)/)
  assert.match(app, /const screenReady = useScreenReady\(screenOpen\)/)
  assert.match(
    app,
    /const pageHidden = coveringPage \|\| \(modalOpen && !screenOpen\) \|\| \(screenOpen && screenReady\)/,
    'the prepared screen must gate the hide, while every other covering layer still hides immediately'
  )
  assert.match(app, /state\.coveringPage > 0/, 'the count comes from the store, not from a second flag list')
})

test('page-replacing screens prepare before hiding and return the page before their exit', () => {
  const app = read(APP)
  const hookStart = app.indexOf('function useScreenReady')
  const hookEnd = app.indexOf('export default function App', hookStart)
  assert.ok(hookStart > 0 && hookEnd > hookStart, 'useScreenReady moved; this gate cannot find its body')
  const hook = app.slice(hookStart, hookEnd)
  assert.match(hook, /useLayoutEffect\(/, 'the reveal gate must arm in the commit, not wait for the scheduler')
  assert.doesNotMatch(hook, /useEffect\(/, 'a passive effect can defer the double-rAF start by hundreds of ms')
  assert.match(hook, /\}, \[screenOpen\]\)/, 'one open transition must arm the gate once')
  assert.match(app, /const screenReady = useScreenReady\(screenOpen\)/, 'the gate has to feed the derived hidden state')

  const settings = read('src/renderer/src/settings.tsx')
  assert.match(
    settings,
    /const close = \(\): void => \{\s*setSettingsOpen\(false\)\s*page\.requestExit\(\)/,
    'the owner flag must clear before the 80ms exit starts, so the page returns on the close frame'
  )
  const palette = read('src/renderer/src/command-palette.tsx')
  assert.match(
    palette,
    /const close = \(\): void => \{\s*setPaletteOpen\(false\)\s*palette\.requestExit\(\)/,
    'the palette has the same close order'
  )
})

/**
 * Once `pageHidden` flips, `setPageHidden` has to run in the commit, not after it.
 *
 * The page is a native view above the DOM. #33 established that a passive effect can defer the IPC by
 * 236-900ms, so the call still belongs in a layout effect. #35 added the other half: before the flip,
 * the settings/palette surface must have painted (`useScreenReady`), so the page stays visible for one
 * or two frames instead of leaving an empty rectangle. This gate protects the IPC half. The same red
 * must appear if the call moves to a passive effect or into `setTimeout`.
 *
 * Source-checked for the reason every gate in this file is: the failure needs a window to see, and
 * moving one hook name back is a one-word edit nobody would question.
 */
test('the page is hidden in a layout effect, and nothing can defer the call', () => {
  const app = read(APP)
  // The whole statement is the anchor, not just the call: it is what makes "the effect's first
  // statement" decidable without parsing. Comments before it are stripped, so explaining it is fine.
  const statement = 'void window.aster.layout.setPageHidden(pageHidden)'
  const at = app.indexOf(statement)
  assert.ok(
    at > 0,
    APP +
      ' no longer contains `' +
      statement +
      '`. If the call moved or was rewritten, update this gate deliberately: what it protects is that ' +
      'the hide reaches main inside the commit, before anything can defer it.'
  )

  // The nearest hook opening before the call has to be the one the call sits inside.
  const hooks = [...app.slice(0, at).matchAll(/use(Layout)?Effect\(\(\)\s*=>\s*\{/g)]
  const enclosing = hooks.at(-1)
  assert.ok(enclosing !== undefined, statement + ' is not inside an effect at all')

  const afterOpener = app.slice((enclosing.index ?? 0) + enclosing[0].length, at)
  assert.ok(
    !/\}\s*,\s*\[/.test(afterOpener),
    statement + ' does not sit inside the nearest effect; the check cannot tell which effect runs it'
  )
  assert.equal(
    enclosing[1],
    'Layout',
    'setPageHidden runs in a passive effect: the scheduler can defer it by 236-900ms (measured), and the ' +
      'native view keeps covering a dialog that is already in the DOM. Use useLayoutEffect so the hide ' +
      'call lands in the same commit as the paint.'
  )

  // Naming the right hook is not enough. setTimeout, queueMicrotask, requestAnimationFrame and .then all
  // keep the hook and defer the call anyway, and the measured 236-900ms is exactly what a deferred call
  // looks like. So the call has to be the body's first statement: stripping comments must leave nothing
  // between the opening brace and it.
  const body = afterOpener.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '')
  assert.equal(
    body.trim(),
    '',
    'the hide call must be the layout effect\'s first statement, with nothing before it but comments. ' +
      'A wrapper keeps the effect and still defers the hide past the paint, which is the 236-900ms ' +
      'this defect was made of.'
  )
})
