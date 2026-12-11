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
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { ACTIONS, RENDERER_ONLY, accelerators, channelFor, matchActions } from '../src/shared/actions.js'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
// The family may live in the composition root or in a file under `src/main/ipc/` (#92). Reading only
// `index.ts` would keep these checks green after an extraction - by finding nothing to match.
const IPCS = path.join(REPO_ROOT, 'src', 'main', 'ipc')
const MAIN = [
  readFileSync(path.join(REPO_ROOT, 'src', 'main', 'index.ts'), 'utf8'),
  ...readdirSync(IPCS)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => readFileSync(path.join(IPCS, name), 'utf8'))
].join(String.fromCharCode(10))

/**
 * Every file that registers a handler: the composition root, plus one file per IPC family under
 * `src/main/ipc/`. Reading only `index.ts` would have quietly stopped covering a family the moment it
 * was extracted - the set would shrink and this test would go on passing.
 */
const mainSources = (): string[] => {
  const dir = path.join(REPO_ROOT, 'src', 'main')
  const families = path.join(dir, 'ipc')
  const files = [path.join(dir, 'index.ts')]
  try {
    for (const name of readdirSync(families)) if (name.endsWith('.ts')) files.push(path.join(families, name))
  } catch {
    // No family directory yet: index.ts is still the only registrant.
  }
  return files.map((file) => readFileSync(file, 'utf8'))
}

const handledChannels = (): Set<string> => {
  const found = new Set<string>()
  for (const source of mainSources()) {
    for (const match of source.matchAll(/ipcMain\.(?:handle|on)\(\s*'([^']+)'/g)) found.add(match[1])
  }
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

test('the table covers the actions the keyboard layer promises', () => {  // Named rather than counted: a count passes when someone swaps one action for another.
  const required = [
    'tabs:create',
    'tabs:close',
    'tabs:reopen',
    'tabs:back',
    'tabs:forward',
    'tabs:reload',
    'tabs:navigate',
    'history:open',
    'window:fullscreen',
    'tabs:takeOver',
    'tabs:handBack',
    'agent:toggle',
    'palette:open',
    'settings:open',
    // 2026-11-20: the zoom ids spent a week in the union but out of the table - bindable in the
    // type system, absent from the palette, claimed by no key. Named here so removing them from
    // ACTIONS fails a test rather than passing one.
    'zoom:in',
    'zoom:out',
    'zoom:reset'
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
  // Zoom went into the union on day one but into the table a week later: the palette cases in
  // command-palette.tsx were live and the rows did not exist. A keyword-level pin, so the next
  // arrival order mistake is caught by the matcher and not only by a missing menu row.
  assert.deepEqual(matchActions('缩放').map((a) => a.id), ['zoom:reset'], '恢复页面缩放 must be findable by keyword; if another action also claims 缩放, decide the order and pin it here')
  assert.deepEqual(matchActions('放大').map((a) => a.id), ['zoom:in'])
  assert.deepEqual(matchActions('缩小').map((a) => a.id), ['zoom:out'])
})

/**
 * The keys zoom claims are the ones a browser's users already have in their fingers, and they are also
 * the two pairs most likely to collide inside this very table (Ctrl+= is Ctrl+plus on layouts where
 * the plus needs Shift). Pinned by name rather than by "some accelerator exists": a re-keyed zoom
 * should be a decision someone reads, not a diff nobody notices.
 */
test('zoom is on the keys the action table promises, and they collide with nothing', () => {
  const zoom = Object.fromEntries(ACTIONS.filter((action) => action.id.startsWith('zoom:')).map((action) => [action.id, action.accelerator]))
  assert.deepEqual(zoom, {
    'zoom:in': 'CmdOrCtrl+=',
    'zoom:out': 'CmdOrCtrl+-',
    'zoom:reset': 'CmdOrCtrl+0'
  })
})

test('fullscreen is F11 and lands on the channel that actually toggles the window', () => {
  const action = ACTIONS.find((candidate) => candidate.id === 'window:fullscreen')
  assert.ok(action, 'fullscreen is missing from ACTIONS')
  assert.equal(action.accelerator, 'F11')
  assert.equal(channelFor('window:fullscreen'), 'aster:window:fullscreen')
  // Not just "a handler exists": the handle has to read the current state and set the opposite one,
  // or F11 would be a one-way trip into full screen with no way back from the keyboard.
  assert.match(
    MAIN,
    /ipcMain\.handle\('aster:window:fullscreen'[\s\S]{0,240}?isFullScreen\(\)[\s\S]{0,160}?setFullScreen\(/
  )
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
    /context\.shortcuts\?\.dispose\(\)/,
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

/**
 * A `RENDERER_ONLY` entry is a promise that the renderer handles the action.
 *
 * The registry is what silences the "does this action reach a channel" check, so an entry there is not a
 * note - it is the assertion "nothing needs to cross the bridge". That assertion is only true if some
 * renderer code responds to the id. Zoom arrived in the table with reasons mentioning `zoom:write` while
 * `command-palette.tsx` had no `zoom:*` branch at all: the key fired, the palette row existed, and
 * nothing happened, with the registry explaining why that was fine.
 *
 * The dispatcher is where ids are handled, so that is what is read here. A second dispatcher would need
 * adding to the search - and that is the correct cost: a new place that answers actions should be a
 * deliberate change to this check, not a silent one.
 */
test('every renderer-only action has a branch that handles it', () => {
  const palette = readFileSync(path.join(REPO_ROOT, 'src', 'renderer', 'src', 'command-palette.tsx'), 'utf8')
  const unhandled = RENDERER_ONLY.filter((entry) => !palette.includes(`case '${entry.id}'`)).map((entry) => entry.id)

  assert.deepEqual(
    unhandled,
    [],
    `RENDERER_ONLY says the renderer handles these, but the dispatcher has no case for them, so the key and the palette row do nothing:\n  ${unhandled.join('\n  ')}`
  )
})

/**
 * A reason that names a channel has to name a channel that exists.
 *
 * `RENDERER_ONLY` carries a sentence explaining why the action needs no `aster:<id>` channel, and those
 * sentences point at the channel that does the work instead - `tabs:create`, `settings:*`, and for the
 * three zoom entries `zoom:write`. The first two exist. `zoom:write` was never created in either
 * direction, so the registry was simultaneously asserting "this needs no channel" and citing a channel
 * as its justification. Nothing in the toolchain reads prose, so it sat there looking authoritative.
 *
 * This is the cheap half of "registration is not permission": the entry may still be wrong, but it may
 * not cite something absent. A wildcard (`settings:*`) is accepted when at least one channel matches,
 * because that is what the wildcard means.
 */
test('a renderer-only reason does not cite a channel that does not exist', () => {
  const channels = handledChannels()
  const preload = readFileSync(path.join(REPO_ROOT, 'src', 'preload', 'index.ts'), 'utf8')
  for (const match of preload.matchAll(/ipcRenderer\.invoke\(\s*'([^']+)'/g)) channels.add(match[1])
  for (const match of preload.matchAll(/ipcRenderer\.send\(\s*'([^']+)'/g)) channels.add(match[1])

  // The reasons are read from the source file rather than from the imported registry. Both give the
  // same strings today; only one of them can be exercised, because a fake tree redirects file reads and
  // cannot redirect an `import`. A check whose failure mode cannot be produced is a check nobody has
  // seen work, and this one has already been wrong once.
  const registry = readFileSync(path.join(REPO_ROOT, 'src', 'shared', 'actions.ts'), 'utf8')
  const reasons = [...registry.matchAll(/\{\s*id:\s*'([^']+)'\s*,\s*reason:\s*'([^']*)'/g)].map((match) => ({
    id: match[1],
    reason: match[2],
  }))
  // Cross-check, not a floor. "At least five" would let a broken pattern keep passing while quietly
  // scanning four of eleven entries; comparing the id sets proves the scan saw exactly the registry.
  assert.deepEqual(
    reasons.map((entry) => entry.id).sort(),
    RENDERER_ONLY.map((entry) => entry.id).sort(),
    'the reasons read from src/shared/actions.ts and the imported registry disagree; the scan pattern no longer matches the file',
  )

  const cited: Array<{ id: string; channel: string }> = []
  for (const entry of reasons) {
    for (const match of entry.reason.matchAll(/`?\b([a-z][a-z-]*:(?:\*|[a-z][a-z-]*))\b`?/g)) {
      // A name that is itself an action id is a cross-reference to another action, not a channel
      // citation: "same path as zoom:in" is prose about an action. Only names that are not ids --
      // `zoom:write`, `settings:*` -- are read as channels here.
      if (ACTIONS.some((action) => action.id === match[1])) continue
      cited.push({ id: entry.id, channel: 'aster:' + match[1] })
    }
  }

  // The anchor is the registry size, not the number of citations. Zero citations is a legitimate state:
  // every reason could be rewritten to name no channel at all ("the panel owns its own visibility"),
  // and an anchor on citations would then red for the wrong reason - which Noel caught when he read
  // this. What must never happen is the loop running over nothing, so that is what is asserted.
  assert.ok(
    RENDERER_ONLY.length >= 5,
    'the renderer-only registry has ' + RENDERER_ONLY.length + ' entries; if it really shrank, this check is stale',
  )

  const missing = cited
    .filter((entry) => (entry.channel.endsWith(':*') ? ![...channels].some((channel) => channel.startsWith(entry.channel.slice(0, -1))) : !channels.has(entry.channel)))
    .map((entry) => `${entry.id}: reason cites ${entry.channel}`)

  assert.deepEqual(
    missing,
    [],
    `these reasons justify a renderer-only entry by naming a channel that does not exist, so the justification is false:\n  ${missing.join('\n  ')}`
  )
})
