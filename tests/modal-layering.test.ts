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
  settingsOpen: 'modal: the appearance dialog is a DOM overlay',
  providerOpen: 'modal: the model-connection dialog is a DOM overlay',
  agentOpen: 'not modal: a side panel that shares the row with the page, so the page is not covered',
  chatListOpen: 'not modal: it expands inside the sidebar, above no page content'
}

const storeFlags = (source: string): string[] =>
  [...source.matchAll(/^\s{2}([a-zA-Z]+Open): boolean$/gm)].map((match) => match[1])

/** The right-hand side of the expression that decides whether the page is hidden. */
const modalExpression = (source: string): string | null => {
  const line = /const\s+modalOpen\s*=\s*([^\n]+)/.exec(source)
  return line === null ? null : line[1].trim()
}

test('every modal-open flag in the store hides the page while it is open', () => {
  const flags = storeFlags(read(STORE))
  const expression = modalExpression(read(APP))

  assert.ok(
    flags.length >= 3,
    'the store scan found ' + flags.length + ' *Open flags; if it stopped finding them, this check would pass by looking at nothing'
  )
  assert.ok(expression !== null, APP + ' no longer computes a modalOpen expression, so nothing hides the page')

  const unclassified = flags.filter((flag) => FLAGS[flag] === undefined)
  assert.deepEqual(unclassified, [], 'a new *Open flag arrived without saying whether it is a modal:\n  ' + unclassified.join('\n  '))

  // The expression is written out rather than built from a list on purpose: a list would hide which
  // modals exist exactly where it matters. The cost is that this check reads text, and the text has to
  // stay greppable - which is a smaller price than a modal that opens behind a page.
  const missing = flags.filter((flag) => FLAGS[flag].startsWith('modal:') && !expression.includes(flag))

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
    /setPageHidden\(modalOpen\)/,
    'modalOpen must be what is passed to setPageHidden, or the two drift apart silently'
  )
})
