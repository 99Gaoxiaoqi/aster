/**
 * @kind detection
 *
 * The application menu exists, names only actions the table already defines, and sends them through the one
 * action path.
 *
 * The rule this file exists for: a menu is a second place where "what the app can do" can be written down, and a
 * second place drifts. Every clickable row must carry an `ActionId` from `ACTIONS`; if a row needs behaviour the
 * table does not have, the fix is a table row, not a private handler hidden in this file.
 *
 * Accelerators are deliberately absent and asserted absent: the keyboard layer already owns those keys, and a menu
 * accelerator would fire the same action a second time on the same keystroke.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { ACTIONS, actionById, type ActionId } from '../src/shared/actions.js'
import { buildAppMenuTemplate, type AppMenuItem } from '../src/main/app-menu.js'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8')

const flatten = (items: readonly AppMenuItem[]): AppMenuItem[] =>
  items.flatMap((item) => [item, ...(item.submenu === undefined ? [] : flatten(item.submenu))])

test('the menu has the five named groups, in the order a person reads them', () => {
  const menu = buildAppMenuTemplate({ run: () => undefined, language: 'zh-CN' })
  assert.deepEqual(
    menu.map((group) => group.label),
    ['文件', '编辑', '视图', '历史', '帮助']
  )
  for (const group of menu) assert.ok((group.submenu ?? []).length > 0, `${group.label} is empty`)
})

test('every clickable row runs an id from the action table, and nothing else', () => {
  const ran: ActionId[] = []
  const clickable = flatten(buildAppMenuTemplate({ run: (id) => ran.push(id), language: 'zh-CN' })).filter(
    (item) => item.click !== undefined
  )
  assert.ok(clickable.length >= 10, `expected a usable menu, found ${clickable.length} clickable rows`)
  for (const item of clickable) item.click?.()
  const known = new Set(ACTIONS.map((action) => action.id))
  assert.deepEqual(
    ran.filter((id) => !known.has(id)),
    [],
    'the menu invents an action id the table does not define'
  )
  // Zoom is called out because the task names those three keys: they were in the table and unbindable.
  for (const id of ['zoom:in', 'zoom:out', 'zoom:reset'] as ActionId[]) {
    assert.ok(ran.includes(id), `${id} is missing from the menu`)
    assert.ok(actionById(id) !== undefined)
  }
})

test('roles cover the editing commands, so the menu does not reimplement them', () => {
  const roles = new Set(
    flatten(buildAppMenuTemplate({ run: () => undefined, language: 'zh-CN' }))
      .map((item) => item.role)
      .filter((role): role is string => role !== undefined)
  )
  for (const role of ['undo', 'redo', 'cut', 'copy', 'paste', 'selectAll', 'quit', 'about']) {
    assert.ok(roles.has(role), `the menu is missing the ${role} role`)
  }
})

test('no row carries an accelerator: the keyboard layer already claims those keys', () => {
  const withAccelerator = flatten(buildAppMenuTemplate({ run: () => undefined, language: 'zh-CN' })).filter(
    (item) => 'accelerator' in item || 'accelerator' in (item as Record<string, unknown>)
  )
  assert.deepEqual(withAccelerator, [], 'a menu accelerator would deliver a second copy of the same keystroke')
})

test('the window installs the menu, and rows go out on the event the renderer listens to', () => {
  // The host owns the three calls; the composition root owns "it is actually installed". Both halves are
  // asserted, because either one alone passes while the other is missing.
  const host = code(read('src/main/app-menu/init.ts'))
  const main = code(read('src/main/index.ts'))
  assert.match(host, /Menu\.setApplicationMenu\(/, 'no application menu is installed')
  assert.match(host, /buildAppMenuTemplate\(\{/, 'the template is never built')
  assert.match(host, /win\.webContents\.send\(ACTION_EVENT, id\)/, 'a menu row does not reach the action runner')
  assert.match(main, /appMenu\.install\(\)/, 'the composition root never installs the menu')
  assert.match(
    code(read('src/renderer/src/command-palette.tsx')),
    /window\.aster\.actions\.onInvoke/,
    'the renderer does not listen on the event the menu sends'
  )
})

/**
 * Two of the host's facts are read at build time and one at click time, and that asymmetry is the reason it
 * exists: a baked target window sends every row to whatever was focused when the menu was built.
 */
test('the menu reads its language and recording when built, and the target window per click', () => {
  const host = code(read('src/main/app-menu/init.ts'))
  assert.match(host, /language: deps\.language\(\)/, 'the language is no longer read when the menu is built')
  assert.match(host, /recording: \(\) => deps\.recording\(\)/, 'the recording label is no longer read when built')
  const click = host.slice(host.indexOf('run: (id) =>'))
  const end = click.indexOf('recording:')
  assert.match(click.slice(0, end), /deps\.targetWindow\(\)/, 'the target window is no longer read inside the click')
})

/** Comments mention things in prose; a channel or menu call is only evidence when it is code. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')
}

/**
 * The recording row is one row whose label follows the recorder.
 *
 * Two facts are asserted because both were wrong in the first shape: the label says what pressing it
 * will do (record, or stop the recording open), and the click is the table's `skills:record` id, so
 * the menu and the palette reach the same channel. A menu row with a private handler would start a
 * second recorder that the panel knows nothing about.
 */
test('the File menu has one recording row, labelled by the recorder state', () => {
  const rowsFor = (recording: boolean): AppMenuItem[] =>
    flatten(buildAppMenuTemplate({ run: () => undefined, recording: () => recording, language: 'zh-CN' })).filter(
      (item) => item.click !== undefined && (item.label ?? '').includes('录制')
    )

  assert.deepEqual(rowsFor(false).map((item) => item.label), ['录制技能…'])
  assert.deepEqual(rowsFor(true).map((item) => item.label), ['停止录制'])

  const ran: ActionId[] = []
  const row = flatten(buildAppMenuTemplate({ run: (id) => ran.push(id), language: 'zh-CN' })).find(
    (item) => (item.label ?? '').includes('录制')
  )
  row?.click?.()
  assert.deepEqual(ran, ['skills:record'], 'the row must send the table id the channel is named after')
})
