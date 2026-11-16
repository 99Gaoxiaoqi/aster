/**
 * The action table has to agree with the app.
 *
 * Not "does it parse" - the TypeScript compiler settles that. This asks the two questions that
 * a compiler cannot: does every action land somewhere real, and does it claim a key nobody else
 * claims. Both failures are silent in production (a menu item that does nothing, a shortcut that
 * fires the wrong action), which is why they are worth a gate.
 *
 * It also fails when a registry entry has outlived its reason - a table that is allowed to go
 * stale is worse than no table, because the next reader trusts it.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { ACTIONS, RENDERER_ONLY, accelerators, channelFor, matchActions } from '../src/shared/actions.js'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const MAIN = readFileSync(path.join(REPO_ROOT, 'src', 'main', 'index.ts'), 'utf8')

const handledChannels = (): Set<string> => {
  const found = new Set<string>()
  for (const match of MAIN.matchAll(/ipcMain\.handle\(\s*'([^']+)'/g)) found.add(match[1])
  return found
}

test('every action either reaches a real IPC channel or says why it stays in the renderer', () => {
  const channels = handledChannels()
  const missing: string[] = []

  for (const action of ACTIONS) {
    const channel = channelFor(action.id)
    if (channel === null) continue
    if (!channels.has(channel)) missing.push(`${action.id} -> ${channel}`)
  }

  assert.deepEqual(
    missing,
    [],
    `these actions point at a channel main does not handle, so the menu item would do nothing:\n  ${missing.join('\n  ')}`
  )
})

test('the renderer-only registry has no entries that have since grown a channel', () => {
  const channels = handledChannels()
  const stale = RENDERER_ONLY.filter((entry) => channels.has(`aster:${entry.id}`)).map((entry) => entry.id)

  assert.deepEqual(stale, [], `these ids now have a real channel and must leave RENDERER_ONLY: ${stale.join(', ')}`)
})

test('every renderer-only entry carries a reason someone can disagree with', () => {
  const reasons = RENDERER_ONLY.map((entry) => entry.reason.trim())
  assert.ok(
    reasons.every((reason) => reason.length >= 20),
    `a reason shorter than a sentence is a placeholder: ${JSON.stringify(reasons)}`
  )
})

test('no two actions claim the same accelerator', () => {
  const seen = new Map<string, string>()
  const duplicates: string[] = []

  for (const { id, accelerator } of accelerators()) {
    const key = accelerator.toLowerCase()
    const first = seen.get(key)
    if (first) duplicates.push(`${accelerator}: ${first} and ${id}`)
    else seen.set(key, id)
  }

  assert.deepEqual(duplicates, [], `two actions on one key means one of them silently never fires:\n  ${duplicates.join('\n  ')}`)
})

test('the table covers the actions the keyboard layer promises', () => {
  // Named rather than counted: a count passes when someone swaps one action for another.
  const required = [
    'tabs:create',
    'tabs:close',
    'tabs:reopen',
    'tabs:back',
    'tabs:forward',
    'tabs:reload',
    'tabs:navigate',
    'history:open',
    'tabs:takeOver',
    'tabs:handBack',
    'agent:toggle',
    'palette:open',
    'settings:open'
  ]
  const ids = new Set(ACTIONS.map((action) => action.id))
  const absent = required.filter((id) => !ids.has(id as never))
  assert.deepEqual(absent, [], `missing from the table: ${absent.join(', ')}`)
})

test('palette matching finds an action by label and by keyword, and an empty query lists everything', () => {
  assert.equal(matchActions('').length, ACTIONS.length)
  assert.deepEqual(matchActions('历史').map((a) => a.id), ['history:open'])
  assert.deepEqual(matchActions('palette').map((a) => a.id), ['palette:open'])
  assert.deepEqual(matchActions('  设置  ').map((a) => a.id), ['settings:open'])
  assert.deepEqual(matchActions('zzz-nothing'), [])
})

test('scope filtering keeps app actions reachable from a tab and hides app-only ones from a page', () => {
  const tabScoped = ACTIONS.filter((a) => a.scope === 'tab').map((a) => a.id)
  assert.ok(tabScoped.includes('tabs:close'), 'closing a tab must be offered on a tab')
  assert.ok(!tabScoped.includes('settings:open'), 'settings is not a tab action')
})

test('the keyboard layer is actually wired into the app, not just importable', () => {
  // The module and its unit tests can both be green while nothing calls it - which is exactly what
  // happened on 2026-11-16: shortcuts.ts existed, its tests passed, and pressing Ctrl+T did nothing
  // in the packaged app. A gate that only tests the module cannot see that, so this one reads the
  // file that would have to call it.
  assert.match(MAIN, /registerShortcuts\s*\(/, 'src/main/index.ts never calls registerShortcuts()')
  assert.match(
    MAIN,
    /shortcutBinding\?\.dispose\(\)/,
    'the shortcut listener is never disposed when the window closes'
  )
})

test('the renderer is subscribed to the action event, or every key would be a silent no-op', () => {
  const app = readFileSync(path.join(REPO_ROOT, 'src', 'renderer', 'src', 'App.tsx'), 'utf8')
  const palette = readFileSync(path.join(REPO_ROOT, 'src', 'renderer', 'src', 'command-palette.tsx'), 'utf8')
  assert.ok(
    /actions\.onInvoke\(/.test(app) || /actions\.onInvoke\(/.test(palette),
    'nothing subscribes to aster:action, so main can send and no one listens'
  )
})
