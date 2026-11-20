/**
 * The closed-tab stack: what the new-tab page offers someone who closed the wrong tab.
 *
 * These checks are about the three ways such a list becomes useless rather than wrong-looking:
 *
 *   it forgets the newest close (so the entry the user wants is the one missing),
 *   it grows an entry per close of the same page (so "recently closed" is one site twelve times),
 *   it fills up with our own `aster://` pages (which are one keystroke away and push the real losses off the end).
 *
 * The stack is read from `browser-manager.ts` as text rather than constructed here: `BrowserManager` needs a
 * window, and the suite runs where there is none. What is checkable without a window is the rule, and the rule
 * is the part that would be got wrong.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

// The suite is compiled to CommonJS, so there is no import.meta here; every file-reading test in this tree
// gets the repository root the same way.
const source = readFileSync(join(process.env.ASTER_REPO_ROOT ?? join(__dirname, '..'), 'src/main/browser-manager.ts'), 'utf8')

const sectionOf = (start: string, end: string): string => {
  const from = source.indexOf(start)
  assert.ok(from >= 0, `expected to find ${start}`)
  const to = source.indexOf(end, from)
  assert.ok(to > from, `expected to find ${end} after ${start}`)
  return source.slice(from, to)
}

test('the stack is recorded at the close, before the view is torn down', () => {
  const closeTab = sectionOf('closeTab(id: number): void {', 'listTabs(): TabInfo[] {')
  const remember = closeTab.indexOf('this.rememberClosed(record)')
  const teardown = closeTab.indexOf('removeChildView')
  assert.ok(remember >= 0, 'closeTab must record the tab')
  assert.ok(teardown > remember, 'the record has to happen before the view is removed')
})

test('our own pages and empty urls are not remembered', () => {
  const body = sectionOf('private rememberClosed(', 'closedStackSnapshot()')
  assert.match(body, /aster:\/\//, 'aster:// pages are one keystroke away and must not crowd the stack')
  assert.match(body, /about:blank/, 'a blank tab has nothing to reopen')
  assert.match(body, /url === ''/, 'a tab that never got a url must be skipped')
})

test('a repeat close moves the entry to the front instead of adding a second one', () => {
  const body = sectionOf('private rememberClosed(', 'closedStackSnapshot()')
  assert.match(body, /filter\(\(item\) => item\.url !== url\)/, 'the same url must not appear twice')
  assert.match(body, /unshift\(entry\)/, 'the newest close must be first')
})

test('the stack is capped, and the cap is a number the code names', () => {
  assert.match(source, /CLOSED_STACK_LIMIT = \d+/)
  const limit = Number(/CLOSED_STACK_LIMIT = (\d+)/.exec(source)?.[1])
  assert.ok(limit > 0 && limit <= 50, `a cap of ${limit} is not a stack anybody would page through`)
  assert.match(sectionOf('private rememberClosed(', 'closedStackSnapshot()'), /slice\(0, BrowserManager\.CLOSED_STACK_LIMIT\)/)
})

test('the reader hands out copies, so a caller cannot reorder the live stack', () => {
  const body = sectionOf('closedStackSnapshot()', 'listTabs(): TabInfo[] {')
  assert.match(body, /\.map\(\(entry\) => \(\{ \.\.\.entry \}\)\)/)
  assert.doesNotMatch(body, /return this\.closedStack$/, 'returning the array itself would let a sort rewrite history')
})

test('the stack is not persisted', () => {
  // A saved stack keeps offering pages from last week. If someone ever writes it to disk, that is a decision
  // to make in daylight, not a line that arrives with a refactor.
  const declarations = sectionOf('private readonly closedStack', 'private static readonly CLOSED_STACK_LIMIT')
  assert.doesNotMatch(declarations, /writeFileSync|readFileSync|JSON\.stringify/)
})
