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
    /setPageHidden\(hidden\)/,
    'the derived value must be what is passed to setPageHidden, or the two drift apart silently'
  )
  // Since #7 the hidden state is not "a modal is open" but "something is over the page": the address
  // bar's dropdowns live in local state, so the store carries a count of them. Since #35 a settings or
  // palette screen is prepared first: the page stays visible until that surface has painted.
  assert.match(app, /const screenOpen = useShell\(\(state\) => state\.settingsOpen \|\| state\.paletteOpen\)/)
  assert.match(app, /const immediateHidden = coveringPage \|\| \(modalOpen && !screenOpen\)/)
  assert.match(app, /usePageHidden\(screenOpen \|\| crashed, immediateHidden \|\| crashed\)/, 'the prepared screen hook must own the hide')
  assert.match(app, /state\.coveringPage > 0/, 'the count comes from the store, not from a second flag list')
})

test('page-replacing screens prepare before hiding and return the page before their exit', () => {
  const app = read(APP)
  const hookStart = app.indexOf('function usePageHidden')
  const hookEnd = app.indexOf('export default function App', hookStart)
  assert.ok(hookStart > 0 && hookEnd > hookStart, 'usePageHidden moved; this gate cannot find its body')
  const hook = app.slice(hookStart, hookEnd)
  assert.match(hook, /useLayoutEffect\(/, 'the reveal gate must arm in the commit, not wait for the scheduler')
  assert.doesNotMatch(hook, /useEffect\(/, 'a passive effect can defer the double-rAF start by hundreds of ms')
  assert.match(hook, /\}, \[screenOpen, immediateHidden\]\)/, 'one open transition must arm the gate once')
  assert.match(hook, /\(\) => apply\(true\)/, 'the painted callback must issue the hide directly, not set React state')
  assert.doesNotMatch(hook, /setReady|screenReady|useState/, 'the reveal path must not pass through a React state update')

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
 * One initiator owns `setPageHidden`, and its reveal callback does not go through React state.
 *
 * #33 found that a passive effect can defer the hide by hundreds of ms. #35 moved the start earlier
 * but the first version still did `setReady(true)` inside the rAF callback; that React commit became
 * the next deferral point. The gate below makes the command-on-the-frame shape explicit: one call
 * site inside the layout-effect-owned hook, and the callback calls `apply(true)` directly.
 */
test('one layout-effect-owned hook issues the page hide directly', () => {
  const app = read(APP)
  const calls = [...app.matchAll(/window\.aster\.layout\.setPageHidden\(([^)]*)\)/g)]
  assert.equal(calls.length, 1, 'setPageHidden must have exactly one initiator in App.tsx')

  const at = app.indexOf(calls[0]?.[0] ?? '')
  const hooks = [...app.slice(0, at).matchAll(/use(Layout)?Effect\(\(\)\s*=>\s*\{/g)]
  assert.equal(hooks.at(-1)?.[1], 'Layout', 'the single initiator must live in a layout effect')

  assert.doesNotMatch(app, /setReady|screenReady/, 'the reveal path must not reintroduce a React state update')
  assert.match(app, /return whenScreenPainted\([\s\S]*?\(\) => apply\(true\)/)
})
