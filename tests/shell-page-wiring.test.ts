/**
 * @kind regression
 *
 * Two readings from the real window, both the same shape: a surface changed state and nobody was told.
 *
 * - The settings pane's "open the skills page" button did activate the tab, but the dialog stayed in
 *   front of it, so the click looked like it did nothing. Closing the dialog is half the fix; the other
 *   half is where focus lands once the dialog is gone, because a control that unmounts drops focus to
 *   the body and the next Tab starts over at the top of the window.
 * - The reload button kept looking live on a tab whose page the shell draws itself. There is no document
 *   there to fetch again, so it must be grey - and grey with a sentence, or it is the same silence.
 *
 * Both are rendering, so these assertions read the sources, the way the other wiring tests do.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { zhCN } from '../src/renderer/src/messages.js'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8')

test('the settings button closes the dialog before it opens the page', () => {
  const source = read('src/renderer/src/settings.tsx')
  const at = source.indexOf('const open = (): void => {')
  assert.ok(at > 0, 'the skills-page link handler moved; update this check')
  const body = source.slice(at, source.indexOf('\n  }', at))
  const closeAt = body.indexOf('setSettingsOpen(false)')
  const openAt = body.indexOf('openSkillsPage()')
  assert.ok(closeAt >= 0, 'the dialog has to close, or the tab change happens behind it')
  assert.ok(openAt > closeAt, 'close first, then open: the tab is what the person is meant to see')
})

test('the click leaves focus on the strip, not on a dialog that is about to unmount', () => {
  const page = read('src/renderer/src/open-skills-page.ts')
  assert.match(page, /\.tab\[data-tab-id=/, 'focus is handed to the tab button by its own handle')
  assert.match(page, /button\.focus\(\)/, 'the tab button is what receives focus')
  const chrome = read('src/renderer/src/chrome.tsx')
  assert.match(chrome, /data-tab-id=\{tab\.id\}/, 'the tab row has to carry the handle focus looks for')
})

test('focus waits on the store, and never falls back to the body', () => {
  const page = read('src/renderer/src/open-skills-page.ts')
  assert.match(page, /useShell\.subscribe\(/, 'a created tab arrives in the strip when the store says so, not after N frames')
  assert.doesNotMatch(page, /tries - 1|tries = \d/, 'a frame count is a guess that a slow machine loses')
  assert.match(page, /2_000/, 'the wait is bounded')
  assert.match(page, /\.skills-page'\)\?\.focus\(\)/, 'and its end is a real element, not whatever the body is')
  const skills = read('src/renderer/src/skills-page.tsx')
  assert.match(skills, /className="skills-page" tabIndex=\{-1\}/, 'a section cannot take focus without a tab stop of its own')
})

test('reload is grey on a page the shell draws, for a reason it states', () => {
  const chrome = read('src/renderer/src/chrome.tsx')
  const at = chrome.indexOf('aria-label={activeTab?.loading ? t(\'chrome.stopLoading\')')
  assert.ok(at > 0, 'the reload button moved; update this check')
  const button = chrome.slice(at, at + 900)
  assert.match(button, /disabled=\{shellDrawnPage\}/, 'reload cannot fetch a document the shell replaced')
  assert.match(
    button,
    /data-disabled-reason=\{shellDrawnPage \? t\('chrome\.noReload'\)/,
    'the disabled state and the sentence come from the same value, not a second condition that can drift'
  )
  // #7 clamped `.reason-tip` into the topbar row, so the sentence reaches this button through the tip;
  // the native title was removed rather than left to show a second, duplicate tooltip.
  assert.doesNotMatch(button, /title=\{shellDrawnPage/, 'one explanation, not two: the tip and a native title together')
  assert.ok(zhCN['chrome.noReload'].length > 4, 'the reason is a sentence, not a marker')
})

test('a normal page still reloads', () => {
  const chrome = read('src/renderer/src/chrome.tsx')
  const at = chrome.indexOf('aria-label={activeTab?.loading ? t(\'chrome.stopLoading\')')
  const button = chrome.slice(at, at + 900)
  assert.match(button, /window\.aster\.tabs\.reload\(/, 'the live case keeps its handler')
})
