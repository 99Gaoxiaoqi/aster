/**
 * @kind detection
 *
 * A tab may name a page the shell draws instead of a document.
 *
 * The skills page is React that reads the shell's own store (toasts, undo, the agent panel), so it cannot
 * be a document in a tab: a tab's page is a `WebContentsView`, a native layer above the window's DOM, and
 * a second renderer would have none of that. Kaze settled the same question the same way (its
 * `shared/pages.ts` lists the pages drawn in the browser panel), so the shape here is not invented.
 *
 * What this file pins is the part that is silent when wrong: a tab that names a shell page must not be
 * loaded, must not have its view put in front, and must keep the address and title its session file needs.
 * Getting any of those wrong looks like a blank tab, not like an exception.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { SHELL_PAGE_URLS, shellPageOf, shellPageUrl } from '../src/shared/pages.js'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8')
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')

test('the skills address names the skills page, in the shapes Chromium actually reports', () => {
  assert.equal(shellPageOf('aster://skills'), 'skills')
  // Chromium resolves a loaded internal address to its trailing-slash form, and the history page already
  // takes a query string; both are the same page rather than a different one.
  assert.equal(shellPageOf('aster://skills/'), 'skills')
  assert.equal(shellPageOf('aster://skills?tab=market'), 'skills')
  assert.equal(shellPageOf('  ASTER://Skills  '), 'skills')
  assert.equal(shellPageUrl('skills'), SHELL_PAGE_URLS.skills)
})

test('every other address is an ordinary page, including look-alikes', () => {
  for (const url of [
    '',
    'aster://',
    'aster://history',
    'aster://skill',
    'aster://skills-notes',
    'aster://newtab',
    'https://skills',
    'about:blank',
    'https://example.com/aster://skills'
  ]) {
    assert.equal(shellPageOf(url), null, `${JSON.stringify(url)} was taken for the skills page`)
  }
})

test('main loads no document for a shell page and keeps its view out of the window', () => {
  const manager = code(read('src/main/browser-manager.ts'))
  assert.match(manager, /const shellPage = shellPageOf\(url\)/, 'createTab no longer asks whether the address is a shell page')
  assert.match(
    manager,
    /if \(adopted === undefined && shellPage === null\)/,
    'a shell page is being loaded as a document again, so the view would paint over the page the shell draws'
  )
  assert.match(manager, /if \(record\.shellPage === null\) \{\s*this\.win\.contentView\.addChildView/, 'activate attaches the view unconditionally again')
  assert.match(manager, /this\.win\.contentView\.removeChildView\(record\.view\)/, 'activate no longer detaches a shell page view')
})

test('a shell page keeps its address and does not take one from the blank document', () => {
  const manager = code(read('src/main/browser-manager.ts'))
  // The view sits on about:blank; letting `refresh` write what it reports would put an empty tab in the
  // strip and `about:blank` in the session file.
  assert.match(manager, /if \(record\.shellPage !== null\) return/, 'the title/url refresh no longer skips shell pages')
  assert.match(manager, /record\.url = shellPageUrl\(page\)/, 'the address is no longer set from the page it names')
  assert.match(manager, /shellPage: record\.shellPage/, 'TabInfo drops the field the renderer draws from')
})

test('the renderer draws the page inside the rectangle the view would have had', () => {
  const app = code(read('src/renderer/src/App.tsx'))
  assert.match(app, /const shellPage = tabs\.find\(\(tab\) => tab\.id === activeId\)\?\.shellPage \?\? null/, 'App no longer reads the active tab\'s shell page')
  assert.match(app, /<div className="page" ref=\{pageRef\}>\s*\{shellPage === 'skills' \? <SkillsPage/, 'the skills page is not drawn in the page rectangle')
  // The recorder entry is the palette's action, not a second copy of its body: one implementation, one
  // `skill.toggle()` per press.
  assert.match(app, /<SkillsPage onRecord=\{\(\) => runAction\('skills:record'\)\}/, 'the page records through its own path instead of the shared action')
})

test('the settings pane no longer holds a second copy of the skills page', () => {
  const settings = code(read('src/renderer/src/settings.tsx'))
  assert.doesNotMatch(settings, /<SkillsView/, 'SkillsView is mounted in settings again - two live copies of one folder')
  assert.match(settings, /<ScheduleView \/>/, 'the scheduled-anything view lost its only entry point')
  assert.match(settings, /openSkillsPage/, 'the pane has no way through to the page')
})
