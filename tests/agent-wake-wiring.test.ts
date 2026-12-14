import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { codeOnly, effectiveLines } from './support/source-window.js'

/**
 * The wake budget must be asked on the path that creates an agent tab, before that tab's page loads.
 *
 * Why this file exists: `tab-wake-budget.ts` had the whole policy - 20 pages, 10 for the agent, least
 * recently used suspended, pinned never suspended - and exactly one caller, inside `activate`. Agent
 * tabs are created inactive (`createTab({ active: false, agent: true })`), so `activate` never ran for
 * them and the agent budget was arithmetic nobody consulted: twelve agent tabs meant twelve renderers
 * while the policy said ten (measured, #73). Every unit test passed throughout, because a pure module
 * cannot tell you whether anyone calls it.
 *
 * So this is a wiring assertion, and the thing it has to survive is the window being cut short: a
 * `doesNotMatch` over a truncated window passes for the wrong reason. Hence the floor, the positive
 * control, and the ordering assertion - three separate ways for this file to fail loudly.
 */

const ROOT = process.env.ASTER_REPO_ROOT ?? ''
if (ROOT === '') throw new Error('the test runner must pass ASTER_REPO_ROOT')

const SOURCE = readFileSync(path.join(ROOT, 'src/main/browser-manager.ts'), 'utf8')
// The budget's execution moved out of `BrowserManager` in #89 (S1), so the guard lives here now.
const WAKE = readFileSync(path.join(ROOT, 'src/main/tab-wake.ts'), 'utf8')

/** The body of a top-level `export const name = (...) => { ... }`, which closes on a column-0 `}`. */
const functionBody = (source: string, signature: string): string => {
  const lines = source.split(/\r?\n/)
  const start = lines.findIndex((line) => line.startsWith(signature))
  assert.ok(start >= 0, `missing signature: ${signature}`)
  let end = start + 1
  while (end < lines.length && lines[end] !== '}') end += 1
  assert.ok(end < lines.length, `${signature} does not close on a line of its own, so its body cannot be bounded`)
  return lines.slice(start, end + 1).join('\n')
}

/**
 * The body of a class method, from its signature to the first line that is exactly `  }`.
 *
 * `tests/support/source-window.ts` does the same thing for top-level functions, and it cannot be used
 * here: it ends a body at a column-0 `}`, and a method inside a class closes at two spaces. Using it
 * would have run the window to the end of the file - which is worse than a cut, because every
 * `assert.match` below would then pass on text that is not the function at all.
 */
const methodBody = (source: string, signature: string): string => {
  const lines = source.split(/\r?\n/)
  const start = lines.findIndex((line) => line.trimStart().startsWith(signature))
  assert.ok(start >= 0, `missing signature: ${signature}`)
  let end = start + 1
  while (end < lines.length && lines[end] !== '  }') end += 1
  assert.ok(end < lines.length, `${signature} does not close on a line of its own, so its body cannot be bounded`)
  return lines.slice(start, end + 1).join('\n')
}

test('the tab that creates a page asks the wake budget first, so a page never starts before room exists', () => {
  const body = methodBody(SOURCE, 'createTab(')

  // Floor, measured: the body is 6 900 characters at the time of writing. Half of it is a gross-cut
  // detector, not coverage - see the header for what it does and does not catch.
  assert.ok(body.length > 3_000, `createTab body is only ${body.length} characters: the window was cut short`)

  // Positive control: both ends of the ordering assertion must actually be in the window. Without this,
  // a window that contains neither would satisfy "quota comes before load" by accident.
  assert.ok(body.includes('this.applyWakeBudget(id)'), 'the quota call is not in the window at all')
  assert.ok(body.includes('void loading.loadURL(url)'), 'the page load is not in the window at all')

  const quota = body.indexOf('this.applyWakeBudget(id)')
  const load = body.indexOf('void loading.loadURL(url)')
  assert.ok(
    quota < load,
    'the page is loaded before the budget is asked: the tab is given a renderer and only then is room made for it'
  )
})

test('the quota is asked only for agent tabs, so user tabs and restore keep the behaviour they had', () => {
  const body = methodBody(SOURCE, 'createTab(')
  const line = body.split('\n').find((candidate) => candidate.includes('this.applyWakeBudget(id)'))
  assert.ok(line !== undefined, 'the quota call disappeared from createTab')
  // Three conditions, and each one is load-bearing:
  //   options.agent === true  the gap this card closed: agent tabs used to skip the budget entirely
  //   !isPrivate             a private page is not counted anywhere, and a private window has no budget
  //   shellPage === null      a shell page draws itself and loads nothing, so it holds no page to pay for
  for (const guard of ['options.agent === true', '!isPrivate', 'shellPage === null']) {
    assert.ok(line.includes(guard), `the quota call lost its "${guard}" guard: ${line.trim()}`)
  }
})

test('a tab parked on about:blank is not suspended, because that would be its url to come back to', () => {
  // The wake budget stores the victim's current url as what it should restore. `about:blank` is not a
  // page: a tab suspended there wakes up blank, and `list_tabs` then reports `about:blank` as its
  // address. That is the hole #6 closed for the idle sweep, and it became reachable on this path once
  // agent tabs started asking the budget at creation: with the about:blank warm-up before a page loads
  // (#63), a sibling agent tab opened moments earlier is inside exactly that window.
  //
  // A source assertion, because the guard lives in the Electron half: there is no way to drive
  // `applyWakeBudget` without a window, and the alternative - a real window reading - cannot create
  // ten agent tabs without a model turn.
  const body = functionBody(WAKE, 'export const wakeForTab =')
  assert.ok(body.includes("url === 'about:blank'"), 'the victim guard lost its about:blank clause: a tab parked there would be suspended with a blank url to restore')
  // Positive control: the guard is the one that reads the tab's current address, not some other check.
  assert.ok(body.includes('webContents.getURL()'), 'the window does not contain the url read the guard belongs to')
  // And the class still reaches it: a guard in a module nobody calls would pass everything above. The body is
  // checked as its exact effective lines, not with `includes`: `return [] // return wakeForTab(...)` keeps the
  // text in the window while removing the call, and a trailing comment cannot be stripped without also cutting
  // `'aster://newtab'`. This body is meant to be one hand-off, so "exactly the hand-off" is the honest check.
  const handOff = methodBody(SOURCE, 'private applyWakeBudget(')
  assert.ok(codeOnly(handOff).includes('wakeForTab('), 'the class no longer calls the moved budget, so the guard above can never run')
  assert.deepEqual(
    effectiveLines(handOff),
    ['private applyWakeBudget(id: number): string[] {', 'return wakeForTab(id, this.tabs, this.pinnedUrls?.() ?? [])', '}'],
    'applyWakeBudget is meant to be nothing but the wakeForTab hand-off, and its body is something else now'
  )
});
