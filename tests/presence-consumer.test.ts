/**
 * @kind detection
 *
 * Agent presence has a consumer, and the two ownership moves keep it true.
 *
 * The channel, the snapshot and the preload exposure all existed before this; what was missing was any renderer
 * that read them, so a tab could be "Working" in main and blank in the strip. These checks pin the four links a
 * source scan can see - event, store, row, and the main-side sync on take-over/hand-back - plus the one rule the
 * store owns at runtime: a stale snapshot must not overwrite a newer push.
 *
 * Layer 3 is still unverified: a real agent run painting a mark on a real tab row needs a window.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { applyPresenceSnapshot } from '../src/shared/presence-snapshot.js'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8')
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')

test('the renderer applies a presence event through the store, and reads a snapshot on mount', () => {
  const app = code(read('src/renderer/src/App.tsx'))
  assert.match(
    app,
    /event\.type === 'presence'[\s\S]{0,80}setPresence\(/,
    'App.tsx receives the event and does not hand it to the store: the strip would stay blank'
  )
  assert.match(
    app,
    /window\.aster\.agent\.presence\(\)\.then\(/,
    'App.tsx never reads the opening snapshot, so tabs that changed before this window mounted would stay blank'
  )
})

test('a stale presence snapshot cannot move the strip backwards', () => {
  const running = { 7: { state: 'running', holder: 'agent', canStartRound: false, label: 'Working' } }
  const idle = { 7: { state: 'idle', holder: 'agent', canStartRound: true, label: 'Ready' } }
  const applied = applyPresenceSnapshot({ seq: 5, tabs: running }, { seq: 4, tabs: idle })
  assert.equal(applied, null, 'an older answer overwrote a newer push')
  const newer = applyPresenceSnapshot({ seq: 5, tabs: running }, { seq: 6, tabs: idle })
  assert.equal(newer?.tabs[7]?.state, 'idle')
  assert.equal(newer?.seq, 6)
})

test('the tab row draws the state main reported, not a second guess', () => {
  // The call site and the mark now live in different files: the shell hands each row its state, the row draws it.
  const shell = code(read('src/renderer/src/chrome.tsx'))
  const row = code(read('src/renderer/src/tab-row.tsx'))
  assert.match(shell, /presence=\{presence\[tab\.id\]\}/, 'the strip does not pass a tab its presence')
  assert.match(row, /tab-presence/, 'the row has no mark to draw')
  assert.match(row, /presence\.running|presence\.error/, 'the mark has no state-specific word')
})

test('take-over and hand-back both tell the state machine, so the mark follows ownership', () => {
  const manager = code(read('src/main/browser-manager.ts'))
  const takeover = /takeOverTab\([\s\S]*?\n  \}/.exec(manager)
  const handback = /handBackTab\([\s\S]*?\n  \}/.exec(manager)
  assert.ok(takeover !== null && handback !== null, 'the ownership methods are missing')
  assert.match(takeover[0], /applyPresence\(id, 'user:takeover'\)/, 'take-over no longer moves the presence state')
  assert.match(handback[0], /applyPresence\(id, 'user:release'\)/, 'hand-back leaves the tab in taken-over forever')
})

test('main pushes the snapshot on the same event name the preload listens for', () => {
  assert.match(
    code(read('src/main/index.ts')),
    /presenceSink = \(snapshot\) => sendTo\(context, \{ type: 'presence', \.\.\.snapshot \}\)/,
    'the manager decides presence but nothing puts it on the wire'
  )
  assert.match(read('src/preload/index.ts'), /ipcRenderer\.on\('aster:event'/, 'the preload does not forward the event bus')
})
