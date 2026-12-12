/**
 * @kind regression
 *
 * #110's two halves, each with the check that would have caught the old shape:
 *
 *   P1 the pages no longer see the runtime objects - a shape check over the two page files (crumb: while the
 *      pages were nested in `bootstrap`, they named `activityRuntime` and `mediaManager` directly);
 *   P2/P3 the write paths are testable without Electron at all - clear really clears, a failed media start
 *      still answers with the reason, and a cancel says which of the three things happened.
 *
 * A test that only asserted "the file exists" would pass on a page that imported the composition root and
 * reached for its `let`s, which is the shape this card exists to remove.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { createActivityCommands } from '../src/main/activity-commands.js'
import { createDownloadsCommands } from '../src/main/downloads-commands.js'
import { clearedActivity, clearedDownloads } from '../src/main/cleared-snapshots.js'

const root = (): string => {
  const value = process.env.ASTER_REPO_ROOT
  if (value === undefined || value === '') throw new Error('ASTER_REPO_ROOT is not set')
  return value
}

const read = (relative: string): string => readFileSync(join(root(), relative), 'utf8')

test('the two page files name neither the runtime nor the media manager (P1)', () => {
  for (const file of ['src/main/protocol/pages/activity.ts', 'src/main/protocol/pages/downloads.ts']) {
    const source = read(file)
    assert.doesNotMatch(source, /\bactivityRuntime\b/, `${file} still names the activity runtime`)
    assert.doesNotMatch(source, /\bmediaManager\b/, `${file} still names the media manager`)
    assert.doesNotMatch(source, /from '\.\.\/\.\.\/index'|from '\.\/index'/, `${file} imports the composition root`)
  }
  // The door itself: the deps object offers narrow faces now, and no longer the page functions.
  const types = read('src/main/protocol/types.ts')
  assert.match(types, /activityCommands: ActivityCommands/)
  assert.match(types, /downloadsCommands: DownloadsCommands/)
  assert.doesNotMatch(types, /activityPage: \(url: URL\)/)
  assert.doesNotMatch(types, /downloadsPage: \(url: URL\)/)
})

test('activity clear snapshots the rows, empties the store and announces the undo (P2)', () => {
  const calls: string[] = []
  const rows = [{ id: 1 }, { id: 2 }] as never[]
  const commands = createActivityCommands({
    activity: () => ({
      list: (limit: number) => {
        calls.push(`list:${limit}`)
        return rows
      },
      clear: () => calls.push('clear'),
      forgetSite: () => calls.push('forgetSite')
    }) as never,
    runtime: () => ({ clear: () => calls.push('runtime.clear'), forgetSite: () => calls.push('runtime.forgetSite') }) as never,
    settings: () => ({ addActivityExcludedSite: () => [] }) as never,
    broadcast: (event) => calls.push(`broadcast:${JSON.stringify(event)}`),
    openSettings: () => calls.push('settings')
  })

  const outcome = commands.clear()
  assert.deepEqual(outcome, { kind: 'cleared', count: 2 })
  assert.deepEqual(calls.slice(0, 3), ['list:500', 'clear', 'runtime.clear'])
  assert.equal(clearedActivity.current.length, 2)
  assert.match(calls[3] ?? '', /activity-cleared/)
})

test('excluding a site forgets the past in both stores (P2)', () => {
  const calls: string[] = []
  const commands = createActivityCommands({
    activity: () => ({ forgetSite: (site: string) => calls.push(`store:${site}`) }) as never,
    runtime: () => ({ forgetSite: (site: string) => calls.push(`runtime:${site}`) }) as never,
    settings: () => ({ addActivityExcludedSite: (site: string) => (calls.push(`settings:${site}`), []) }) as never,
    broadcast: () => undefined,
    openSettings: () => undefined
  })
  const outcome = commands.exclude('https://www.example.com/a?b')
  assert.deepEqual(outcome, { kind: 'excluded', site: 'example.com' })
  assert.deepEqual(calls, ['settings:example.com', 'store:example.com', 'runtime:example.com'])
})

test('a media start that fails still answers with the reason (P3)', async () => {
  const commands = createDownloadsCommands({
    downloads: () => null,
    runtime: () => null,
    media: () => ({ downloadItem: async () => Promise.reject(new Error('那个页面已经不在了')) }) as never,
    reveal: () => undefined,
    open: async () => '',
    activity: () => null,
    broadcast: () => undefined
  })
  assert.deepEqual(await commands.startMedia(7, 'item-1', 'best'), {
    kind: 'mediaFailed',
    detail: '那个页面已经不在了'
  })
})

test('cancel says which of the three things happened', () => {
  const updates: Array<[string, string]> = []
  const base = {
    downloads: () =>
      ({
        update: (id: string, patch: { state: string }) => updates.push([id, patch.state])
      }) as never,
    reveal: () => undefined,
    open: async () => '',
    activity: () => null,
    broadcast: () => undefined
  }

  const running = createDownloadsCommands({ ...base, runtime: () => ({ cancelByUser: () => true }) as never, media: () => null })
  assert.deepEqual(running.cancel('a'), { kind: 'cancelled' })

  const media = createDownloadsCommands({
    ...base,
    runtime: () => ({ cancelByUser: () => false }) as never,
    media: () => ({ cancel: () => true }) as never
  })
  assert.deepEqual(media.cancel('b'), { kind: 'cancelled' })
  assert.deepEqual(updates, [['b', 'interrupted']])

  const ended = createDownloadsCommands({ ...base, runtime: () => null, media: () => null })
  assert.deepEqual(ended.cancel('c'), { kind: 'ended' })
})

test('downloads clear snapshots the rows before emptying the store', () => {
  const calls: string[] = []
  const commands = createDownloadsCommands({
    downloads: () =>
      ({
        list: () => [{ id: 'x' }, { id: 'y' }],
        clear: () => calls.push('clear')
      }) as never,
    runtime: () => null,
    media: () => null,
    reveal: () => undefined,
    open: async () => '',
    activity: () => null,
    broadcast: (event) => calls.push(`broadcast:${JSON.stringify(event)}`)
  })
  assert.deepEqual(commands.clear(), { kind: 'cleared', count: 2 })
  assert.deepEqual(calls, ['clear', 'broadcast:{"type":"ux","notice":{"kind":"downloads-cleared","count":2}}'])
  assert.equal(clearedDownloads.current.length, 2)
})
