/**
 * @kind regression
 *
 * Stability and memory behaviour that is silent when wrong: main-process failures are recorded and do
 * not take the app down, the shell does not reload a crashing renderer forever, the default cleanup is
 * on, cleaned tabs survive a clear, and streaming updates are coalesced without losing the final state.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createStreamEmitter, STREAM_COALESCE_MS } from '../src/agent/stream-emit.js'
import { CleanedStore, CLEANED_KEEP_MS, configureCleanedStore, resetCleanedStoreForTests } from '../src/main/cleaned-store.js'
import { historyPage, historyPageRoute } from '../src/main/protocol/pages/history.js'
import { BEHAVIOUR_DEFAULTS, SettingsStore } from '../src/main/settings-store.js'
import {
  installUnexpectedErrors,
  logFilePath,
  readRecentLog,
  recordUnexpected,
  writeMainLog
} from '../src/main/unexpected-errors.js'
import { CrashLoop } from '../src/main/window/create.js'
import { TabPresence } from '../src/main/tab-presence.js'
import { TabStore } from '../src/main/tab-store.js'
import type { TabRecord } from '../src/main/tab-record.js'

const tempDir = (): string => mkdtempSync(path.join(tmpdir(), 'aster-stability-'))
const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const source = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8')

test('CrashLoop waits longer on each crash and stops automatic reloads past the limit', () => {
  const loop = new CrashLoop(3, 60_000, 300)
  assert.equal(loop.next(1_000), 300)
  assert.equal(loop.next(2_000), 600)
  assert.equal(loop.next(3_000), 1_200)
  assert.equal(loop.next(4_000), null)
  loop.reset()
  assert.equal(loop.next(5_000), 300)

  const windowed = new CrashLoop(3, 60_000, 300)
  windowed.next(0)
  windowed.next(1_000)
  windowed.next(2_000)
  // After the window, the oldest crashes have aged out; only the two inside it count.
  assert.equal(windowed.next(61_000), 600)
})

test('unexpected main-process errors are written to main.log and the handlers do not throw', () => {
  const dir = tempDir()
  try {
    installUnexpectedErrors(() => dir)
    const error = new Error('main boom')
    const uncaught = process.listeners('uncaughtException').at(-1) as (value: unknown) => void
    const rejection = process.listeners('unhandledRejection').at(-1) as (value: unknown) => void
    assert.equal(typeof uncaught, 'function')
    assert.equal(typeof rejection, 'function')
    uncaught(error)
    rejection('plain rejection')
    recordUnexpected('uncaughtException', new Error('direct boom'), dir)

    assert.equal(existsSync(logFilePath(dir)), true)
    const snapshot = readRecentLog(dir)
    assert.ok(snapshot.lines.some((line) => line.includes('uncaughtException') && line.includes('main boom')))
    assert.ok(snapshot.lines.some((line) => line.includes('unhandledRejection') && line.includes('plain rejection')))
    assert.ok(snapshot.lines.some((line) => line.includes('direct boom')))
    writeMainLog('warn', 'after-install', dir)
    assert.ok(readRecentLog(dir, 1).lines[0]?.includes('after-install'))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('main.log keeps an older file once it grows past the size cap', () => {
  const dir = tempDir()
  try {
    writeFileSync(logFilePath(dir), 'x'.repeat(1_000_001))
    writeMainLog('info', 'new-line', dir)
    assert.equal(existsSync(`${logFilePath(dir)}.1`), true)
    assert.ok(readRecentLog(dir).lines.some((line) => line.includes('new-line')))
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('CleanedStore persists, prunes by retention and removes or takes rows', () => {
  const dir = tempDir()
  try {
    let now = 1_700_000_000_000
    const file = path.join(dir, 'cleaned.json')
    const store = new CleanedStore(file, () => now)
    const added = store.add([
      { url: 'https://one.test/a', title: 'One' },
      { url: 'https://two.test/b', title: '' },
      { url: 'about:blank', title: 'Not web' }
    ])
    assert.equal(added.length, 2)
    assert.equal(store.list()[0]?.title, 'One')
    assert.equal(store.list()[1]?.title, 'https://two.test/b')
    assert.equal(store.remove(added[1]!.id), true)
    assert.equal(store.remove(added[1]!.id), false)
    assert.equal(store.take(added[0]!.id)?.url, 'https://one.test/a')
    assert.equal(store.list().length, 0)

    const second = store.add([{ url: 'https://three.test', title: 'Three' }])
    assert.equal(second.length, 1)
    const reopened = new CleanedStore(file, () => now)
    assert.equal(reopened.list().length, 1)
    now += CLEANED_KEEP_MS + 1
    assert.equal(new CleanedStore(file, () => now).list().length, 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('idle cleanup runs with the default policy even before a behaviour source exists', () => {
  const now = 1_700_000_000_000
  const store = new TabStore()
  const loads: string[] = []
  for (let id = 1; id <= 11; id += 1) {
    const record = {
      id,
      view: {
        webContents: {
          isDestroyed: () => false,
          getURL: () => 'https://old.test/' + String(id),
          loadURL: (target: string) => {
            loads.push(target)
            return Promise.resolve()
          },
          isCurrentlyAudible: () => false,
          isBeingCaptured: () => false,
          executeJavaScript: () => Promise.resolve(false)
        }
      },
      title: 'Old tab ' + String(id),
      url: 'https://old.test/' + String(id),
      lastActiveAt: now - 31 * 60_000,
      pinned: false,
      agent: false,
      muted: false
    } as unknown as TabRecord
    store.set(id, record)
  }
  const presence = new TabPresence({
    store,
    behaviourSource: () => null,
    closeTab: () => undefined,
    emitPresence: () => undefined,
    refreshAgentOverlay: () => undefined,
    publish: () => undefined,
    splitId: () => null
  })
  const suspended = presence.suspendIdleTabs(now)
  assert.equal(suspended.length, 1)
  assert.deepEqual(loads, ['about:blank'])
})

test('idle cleanup defaults to 30 minutes in the rules and a fresh settings store', () => {
  assert.equal(BEHAVIOUR_DEFAULTS.cleanAfterMinutes, 30)
  const dir = tempDir()
  try {
    const settings = new SettingsStore(path.join(dir, 'settings.json'))
    assert.equal(settings.getBehaviour().cleanAfterMinutes, 30)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('streaming updates are coalesced while non-streaming events emit immediately', () => {
  const timers: Array<{ id: number; run: () => void; ms: number; cleared: boolean }> = []
  let nextId = 1
  const clock = {
    setTimeout(run: () => void, ms: number): unknown {
      const timer = { id: nextId++, run, ms, cleared: false }
      timers.push(timer)
      return timer.id
    },
    clearTimeout(handle: unknown): void {
      const timer = timers.find((entry) => entry.id === handle)
      if (timer !== undefined) timer.cleared = true
    }
  }
  const emitter = createStreamEmitter(33, clock)
  let emitted = 0
  const emit = (): void => {
    emitted += 1
  }
  for (let index = 0; index < 20; index += 1) emitter.event({ type: 'message_update' }, emit)
  assert.equal(emitted, 0)
  assert.equal(timers.length, 1)
  assert.equal(timers[0]?.ms, STREAM_COALESCE_MS)
  timers[0]?.run()
  assert.equal(emitted, 1)
  assert.equal(emitter.pending(), false)

  emitter.event({ type: 'message_update' }, emit)
  emitter.event({ type: 'tool_execution_start' }, emit)
  assert.equal(emitted, 2)
  assert.equal(timers[1]?.cleared, true)

  emitter.event({ type: 'message_update' }, emit)
  emitter.cancel()
  timers[1]?.run()
  assert.equal(emitted, 2)
})

test('the history page lists recently cleaned tabs and supports remove and restore', () => {
  const cleaned = new Map<string, { id: string; url: string; title: string; cleanedAt: number }>()
  cleaned.set('c1', { id: 'c1', url: 'https://cleaned.test/', title: 'Cleaned page', cleanedAt: 1_700_000_000_000 })
  const fakeCleaned = {
    list: () => [...cleaned.values()],
    remove: (id: string) => cleaned.delete(id),
    take: (id: string) => {
      const found = cleaned.get(id) ?? null
      cleaned.delete(id)
      return found
    },
    clear: () => cleaned.clear()
  }
  const deps = {
    pageLanguage: () => 'en' as const,
    pageFontScale: () => 1,
    activeProfileId: () => 'default',
    storesFor: () => ({
      history: {
        delete: () => false,
        list: () => [],
        clear: () => undefined
      }
    }),
    historyListRows: () => ({ rows: [], total: 0, problems: [] }),
    favicons: () => null,
    escapeHtml: (value: string) => value,
    cleaned: fakeCleaned
  }
  const html = historyPage(new URL('aster://history'), deps)
  assert.match(html, /Recently cleaned/)
  assert.match(html, /Cleaned page/)
  assert.match(html, /action=restore&amp;id=c1|action=restore&id=c1/)
  const removed = historyPage(new URL('aster://history?action=remove-cleaned&id=c1'), deps)
  assert.match(removed, /Removed\./)
  assert.equal(cleaned.has('c1'), false)

  const dir = tempDir()
  try {
    const store = configureCleanedStore(path.join(dir, 'cleaned.json'))
    store.add([{ url: 'https://restore.test/', title: 'Restore me' }])
    const route = historyPageRoute(new URL(`aster://history?action=restore&id=${store.list()[0]!.id}`), deps as never)
    assert.equal(route.status, 302)
    assert.equal(route.headers.get('location'), 'https://restore.test/')
    assert.equal(store.list().length, 0)
  } finally {
    resetCleanedStoreForTests()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the shell, logs card and crash page are wired to the new surfaces', () => {
  const app = source('src/renderer/src/App.tsx')
  assert.match(app, /import \{ CrashPage \} from '\.\/crash-page'/)
  assert.match(app, /activeTab\?\.crashed === true/)
  assert.match(app, /window\.aster\.tabs\.navigate\(activeTab\.id/)
  assert.match(app, /<CrashPage/)
  const crash = source('src/renderer/src/crash-page.tsx')
  assert.match(crash, /crashPageCopy/)
  assert.match(crash, /onReload/)
  const settings = source('src/renderer/src/settings.tsx')
  assert.match(settings, /<LogsSettings \/>/)
  const logs = source('src/renderer/src/logs-settings.tsx')
  assert.match(logs, /window\.aster\.logs/)
  assert.match(logs, /logsCopy/)
  assert.match(source('src/main/ipc/settings.ts'), /aster:logs:recent/)
  assert.match(source('src/preload/index.ts'), /logs: \{/)
  const create = source('src/main/window/create.ts')
  assert.match(create, /render-process-gone/)
  assert.match(create, /shellCrashLoop/)
  const main = source('src/main/index.ts')
  assert.match(main, /installUnexpectedErrors/)
  assert.match(main, /configureCleanedStore/)
})
