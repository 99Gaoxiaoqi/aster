/**
 * @kind detection
 *
 * Private tabs, checked where they can be checked without a window.
 *
 * The promise of a private tab is a negative: nothing about it is written down. Negatives cannot be
 * asserted by looking at what appears, so this file does the next best thing - it reads the code that
 * would write, and fails when a writer does not ask whether the tab is private. That is a weaker check
 * than running the browser, and it is the one that catches the writer somebody adds next month.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const MANAGER = 'src/main/browser-manager.ts'

const source = (rel: string): string => {
  assert.ok(REPO_ROOT, 'ASTER_REPO_ROOT is not set - run the suite through `npm test`')
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8')
}

test('a private tab is created in an in-memory session, not the default one', () => {
  const text = source(MANAGER)
  // `persist:` is the prefix Electron uses for on-disk partitions; without it the session lives in memory
  // only. A private tab that shares `session.defaultSession` would write cookies and cache to disk and
  // be indistinguishable from a normal one.
  assert.match(text, /fromPartition\('aster-private'/, 'no in-memory partition is created for private tabs')
  assert.match(text, /cache: false/, 'the private partition keeps a disk cache')
  // The premise changed on 2026-11-17: a view is now always given an explicit session, because the layout
  // plan can put pages in their own partition. The assertion therefore checks both halves of the same
  // promise - a private tab gets the in-memory one, and no tab falls back to the default by omission.
  assert.match(text, /\{ session: privateSession \}/, 'the view is not given the private session')
  assert.match(text, /\{ session: this\.webSession\(\) \}/, 'a non-private view is not given an explicit session')
})

test('the writers ask first: session restore, history and activity', () => {
  const text = source(MANAGER)

  // Session restore: a saved file that lists private pages is the one leak that survives a restart.
  const restore = /const records = \[\.\.\.this\.tabs\.values\(\)\]\.filter\((.*)$/m.exec(text)
  assert.ok(restore !== null, 'the session-restore filter is no longer where this check looks')
  assert.match(restore[1] ?? '', /!tab\.private/, 'session restore does not exclude private tabs')

  // History and activity are written from one place each, and both are behind the same early return.
  const visit = /if \(record\.private\) return/.exec(text)
  assert.ok(visit !== null, 'the navigation handler has no private-tab guard, so history would record it')
  const guardAt = visit.index ?? 0
  const historyAt = text.indexOf('this.onVisit?.', guardAt - 2000)
  const activityAt = text.indexOf('this.onActivity?.', guardAt - 2000)
  assert.ok(historyAt > guardAt, 'the history write happens before the private guard')
  assert.ok(activityAt > guardAt, 'the activity write happens before the private guard')
})

test('the tab says it is private, so the strip can show it', () => {
  const text = source(MANAGER)
  assert.match(text, /private: record\.private/, 'TabInfo does not carry the private flag, so nothing can display it')
  assert.match(source('src/renderer/src/chrome.tsx'), /tab\.private === true/, 'the tab strip does not render a private mark')
})

test('the action and its channel agree, which is what makes the key work', () => {
  // The action-table gate derives the channel name from the action id; this is the pair that has to match.
  const main = source('src/main/index.ts')
  assert.match(main, /handle\('aster:tabs:newPrivate'/, 'no handler for the private-tab action')
  assert.match(source('src/shared/actions.ts'), /id: 'tabs:newPrivate'/, 'the action is gone from the table')
})
