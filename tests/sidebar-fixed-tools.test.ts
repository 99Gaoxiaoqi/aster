/**
 * @kind regression
 *
 * One page, one tab: which tab counts as "that page", and which surfaces have to agree.
 *
 * The pages were opened by two different rules. The sidebar footer's history button found the tab that
 * was already there and reused it; `history:open` - the accelerator, the File menu, the pinned toolbar
 * button - called `tabs.create` unconditionally, so it made a new history page on every press. Read as
 * the owner saw it: the same command made one history page or five depending on which door it came
 * through, and #30 was moving that door to the most prominent spot on the bar.
 *
 * `pageKeyOf` is the fix - one answer to "which page is this tab showing" - so these assertions are
 * about it answering the same way for every door, and about the doors not keeping their own copy.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { PAGE_URLS, pageKeyOf, pageKeyOfUrl } from '../src/shared/page-key.js'

const root = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const read = (rel: string): string => readFileSync(join(root, rel), 'utf8')

test('a history tab is recognised by shape, not by prefix', () => {
  assert.equal(pageKeyOfUrl('aster://history'), 'history')
  assert.equal(pageKeyOfUrl('aster://history/'), 'history', 'the trailing-slash form Chromium reports')
  assert.equal(pageKeyOfUrl('aster://history?q=react'), 'history', 'a search is the same page')
  assert.equal(pageKeyOfUrl('aster://history#top'), 'history', 'a fragment is the same page')
  // The prefix check these replaced matched this too, and it is not a history page.
  assert.equal(pageKeyOfUrl('aster://historyfoo'), null)
  assert.equal(pageKeyOfUrl('https://example.com/history'), null, 'a web page is not our page')
})

test('the shell page main resolved wins over the address', () => {
  assert.equal(pageKeyOf({ shellPage: 'skills', displayUrl: 'aster://skills' }), 'skills')
  // A tab mid-navigation, before its address settles: main already knows what it is.
  assert.equal(pageKeyOf({ shellPage: 'skills', displayUrl: '' }), 'skills')
  // The history page is a real document, so main resolves no shell page for it - the address is the
  // only evidence, which is exactly why the shape rule above has to exist.
  assert.equal(pageKeyOf({ shellPage: null, displayUrl: 'aster://history?q=x' }), 'history')
  assert.equal(pageKeyOf({ shellPage: null, displayUrl: 'https://example.com' }), null)
})

test('every page has exactly one address, and no page is a shell page by accident', () => {
  assert.deepEqual(Object.keys(PAGE_URLS).sort(), ['history', 'skills'])
  assert.equal(PAGE_URLS.skills, 'aster://skills')
  assert.equal(PAGE_URLS.history, 'aster://history')
})

test('both openers are wrappers over one implementation', () => {
  const tabs = read('src/renderer/src/page-tabs.ts')
  assert.match(tabs, /export const openPage = /, 'the shared opener is gone')
  assert.equal((tabs.match(/\.create\(/g) ?? []).length, 1, 'a second create path appeared')

  for (const [file, name, page] of [
    ['src/renderer/src/open-skills-page.ts', 'openSkillsPage', 'skills'],
    ['src/renderer/src/open-history-page.ts', 'openHistoryPage', 'history']
  ] as const) {
    const source = read(file)
    assert.match(source, new RegExp(`openPage\\('${page}'`), `${name} does not use the shared opener`)
    assert.doesNotMatch(source, /tabs\.create\(/, `${name} builds its own tab`)
  }
})

test('the accelerator goes through the same opener as the button', () => {
  const palette = read('src/renderer/src/command-palette.tsx')
  const at = palette.indexOf("case 'history:open':")
  assert.ok(at > 0, 'the history branch moved; update this check')
  const branch = palette.slice(at, palette.indexOf('case ', at + 10))
  assert.match(branch, /openHistoryPage\(\)/, 'the accelerator still builds a tab of its own')
  assert.doesNotMatch(branch, /tabs\.create\(/, 'the accelerator still builds a tab of its own')
})

test('the buttons that are already on the bar cannot be pinned a second time', () => {
  const toolbar = read('src/renderer/src/sidebar-toolbar.tsx')
  const shared = read('src/shared/toolbar.ts')
  // The default list is schema: main falls back to it when the file is missing, so it cannot live in
  // the component while the store keeps its own copy.
  assert.match(shared, /DEFAULT_TOOLBAR_PINS: readonly string\[\] = \['settings:open'\]/, 'settings is still the default pin')
  assert.match(toolbar, /useState<string\[\]>\(\(\) => \[\.\.\.DEFAULT_TOOLBAR_PINS\]\)/, 'the bar starts from the shared defaults')
  assert.match(toolbar, /!FIXED_IDS\.has\(action\.id\)/, 'the "+" menu still offers a fixed button')
  assert.match(toolbar, /withoutFixedIds\(ids, FIXED_IDS\)/, 'a stored pin of history survives')
  // Order on screen: the fixed pair, then the line, then the pins.
  const divider = toolbar.indexOf('toolbar-divider')
  const pins = toolbar.indexOf('{pinned.map(')
  assert.ok(divider > 0 && pins > divider, 'the divider no longer separates the fixed pair from the pins')
})

test('a toolbar change that main refused is undone in the bar, and the person is told', () => {
  // The bar draws the change before main answers, so a rejected write has to take that draw back.
  // Leaving the button up is the defect this card exists for: the pin looks saved and the next launch
  // disagrees. The toast is the other half - an undo the person cannot see is a silent loss.
  const toolbar = read('src/renderer/src/sidebar-toolbar.tsx')
  const at = toolbar.indexOf('.catch(() => {')
  assert.ok(at > 0, 'the toolbar has no failure path for a refused write')
  const block = toolbar.slice(at, toolbar.indexOf('})', at) + 2)
  assert.match(block, /setPinned\(previous\)/, 'the bar keeps the refused list on screen')
  assert.match(block, /showToast\(t\('toolbar\.saveFailed'\)\)/, 'the failure is silent')
  const messages = read('src/renderer/src/messages.ts')
  assert.equal((messages.match(/'toolbar\.saveFailed':/g) ?? []).length, 2, 'one language is missing the message')
})

test('a fixed button has no "unpin" of its own to offer', () => {
  // The fixed pair is not in the user's pinned list, so a right-click that offered "unpin" would be a
  // promise the bar cannot keep - the button stays. No pin hint in the title, no context menu handler.
  const toolbar = read('src/renderer/src/sidebar-toolbar.tsx')
  const fixed = toolbar.slice(toolbar.indexOf('{FIXED.map('), toolbar.indexOf('{pinned.map('))
  assert.ok(fixed.length > 0, 'the fixed block moved; update this check')
  assert.doesNotMatch(fixed, /onContextMenu/, 'a fixed button opens the unpin menu')
  assert.doesNotMatch(fixed, /unpinHint/, 'a fixed button advertises "right-click to unpin"')
  assert.match(fixed, /title=\{label\}/, 'the fixed button names itself; it must not also describe an unpin')
  // The pins keep theirs.
  assert.match(toolbar, /unpinHint/, 'the pinned buttons lost their unpin hint')
})

test('reusing an agent tab, and which duplicate wins, are both stated decisions', () => {
  const tabs = read('src/renderer/src/page-tabs.ts')
  // The `!tab.agent` guard lived on the footer's history button only; merging the doors dropped it. That
  // has to read as a decision with its reason (activate does not take over), or the next person calls it a
  // missing check and adds it back.
  assert.match(tabs, /takeOverTab/, 'nothing says why an agent tab may be reused')
  // Two history tabs can both be "the history page"; `find` takes the first, so a `?q=` tab is not
  // preferred. Accepted rather than sorted - say so, because it is visible behaviour.
  assert.match(tabs, /creation order/, 'the "first match wins" rule is not written down')
})
