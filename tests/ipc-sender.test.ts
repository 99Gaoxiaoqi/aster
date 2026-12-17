/**
 * @kind regression
 *
 * The sender gate is the one thing standing between a privileged channel and any webContents that is
 * not one of Aster's own UI surfaces. These tests drive the decision table and the wrapper directly:
 * the right sender gets through, a wrong webContents, role, frame or document is refused before the
 * handler runs, and a refusal leaves one log line and a rejected promise.
 */
import assert from 'node:assert/strict'
import test, { after } from 'node:test'

import {
  guardIpcHandler,
  ipcSenderFacts,
  ipcSurfaceRole,
  isAllowedIpcSender,
  registerIpcSurface,
  type IpcSenderFacts
} from '../src/main/ipc-sender.js'

const SHELL_ID = 501
const LITTLE_ID = 502
const UNREGISTERED_ID = 503
const SHELL_URL = 'file:///C:/app/out/renderer/index.html'
const LITTLE_URL = 'file:///C:/app/out/renderer/little.html'
const EXTENSION_URL = 'chrome-extension://abcdefghijklmnopabcdefghijklmnop/popup.html'

const shellOff = registerIpcSurface(SHELL_ID, { role: 'shell', allowsUrl: (url) => url === SHELL_URL })
const littleOff = registerIpcSurface(LITTLE_ID, { role: 'little', allowsUrl: (url) => url === LITTLE_URL })

const facts = (senderId: number, isMainFrame: boolean, frameUrl: string | null): IpcSenderFacts => ({
  senderId,
  frameId: isMainFrame ? 1 : 2,
  isMainFrame,
  frameUrl
})

test('ipcSenderFacts reads the webContents id, frame id, main-frame flag and frame URL', () => {
  assert.deepEqual(
    ipcSenderFacts({ sender: { id: 7 }, frameId: 1, senderFrame: { url: SHELL_URL, parent: null } }),
    { senderId: 7, frameId: 1, isMainFrame: true, frameUrl: SHELL_URL }
  )
  assert.deepEqual(
    ipcSenderFacts({ sender: { id: 7 }, frameId: 3, senderFrame: { url: SHELL_URL, parent: {} } }),
    { senderId: 7, frameId: 3, isMainFrame: false, frameUrl: SHELL_URL }
  )
  assert.deepEqual(ipcSenderFacts({ sender: { id: 7 }, frameId: 2, senderFrame: null }), {
    senderId: 7,
    frameId: 2,
    isMainFrame: false,
    frameUrl: null
  })
})

test('the right surface passes for its own document on the main frame', () => {
  assert.equal(isAllowedIpcSender(facts(SHELL_ID, true, SHELL_URL), ['shell']), true)
  assert.equal(isAllowedIpcSender(facts(SHELL_ID, true, SHELL_URL), ['shell', 'little']), true)
  assert.equal(isAllowedIpcSender(facts(LITTLE_ID, true, LITTLE_URL), ['little']), true)
  assert.equal(isAllowedIpcSender(facts(LITTLE_ID, true, LITTLE_URL), ['shell', 'little']), true)
  assert.equal(isAllowedIpcSender(facts(SHELL_ID, true, EXTENSION_URL), ['shell', 'extension']), true)
  assert.equal(isAllowedIpcSender(facts(UNREGISTERED_ID, true, EXTENSION_URL), ['extension']), true)
})

test('an unregistered webContents, wrong role, subframe or foreign document is refused', () => {
  // No surface was registered for this id: a tab, an overlay, a stray BrowserWindow - none inherit IPC.
  assert.equal(isAllowedIpcSender(facts(UNREGISTERED_ID, true, SHELL_URL), ['shell']), false)
  // The Little Window shares the preload but not the shell role.
  assert.equal(isAllowedIpcSender(facts(LITTLE_ID, true, LITTLE_URL), ['shell']), false)
  // The shell window does not get the Little Window's role, and little.moveToAster admits only little.
  assert.equal(isAllowedIpcSender(facts(SHELL_ID, true, SHELL_URL), ['little']), false)
  // A subframe of a registered window is never trusted, even with the right URL.
  assert.equal(isAllowedIpcSender(facts(SHELL_ID, false, SHELL_URL), ['shell']), false)
  assert.equal(isAllowedIpcSender(facts(LITTLE_ID, false, LITTLE_URL), ['shell', 'little']), false)
  // A registered webContents that navigated away (or has no frame yet) loses the bridge.
  assert.equal(isAllowedIpcSender(facts(SHELL_ID, true, 'https://example.com/'), ['shell']), false)
  assert.equal(isAllowedIpcSender(facts(SHELL_ID, true, LITTLE_URL), ['shell']), false)
  assert.equal(isAllowedIpcSender(facts(SHELL_ID, true, null), ['shell']), false)
  // An extension URL is only admitted by a handler that names the extension role.
  assert.equal(isAllowedIpcSender(facts(UNREGISTERED_ID, true, EXTENSION_URL), ['shell']), false)
  assert.equal(isAllowedIpcSender(facts(SHELL_ID, true, SHELL_URL), ['extension']), false)
})

test('unregistering forgets the surface, and an old unregister cannot remove a newer one', () => {
  const id = 601
  const first = registerIpcSurface(id, { role: 'shell', allowsUrl: () => true })
  assert.equal(ipcSurfaceRole(id), 'shell')
  const second = registerIpcSurface(id, { role: 'little', allowsUrl: () => true })
  assert.equal(ipcSurfaceRole(id), 'little')
  first()
  assert.equal(ipcSurfaceRole(id), 'little', 'the first unregister must not delete the replacement surface')
  second()
  assert.equal(ipcSurfaceRole(id), undefined)
  assert.equal(isAllowedIpcSender(facts(id, true, SHELL_URL), ['little']), false)
})

test('the wrapper lets the right sender through and returns the handler value', () => {
  const calls: Array<{ senderId: number; args: unknown[] }> = []
  const warnings: string[] = []
  const handler = guardIpcHandler(
    'aster:test:echo',
    ['shell'],
    (event, value: string) => {
      calls.push({ senderId: event.sender.id, args: [value] })
      return value.toUpperCase()
    },
    (line) => warnings.push(line)
  )
  const event = { sender: { id: SHELL_ID }, frameId: 1, senderFrame: { url: SHELL_URL, parent: null } }
  assert.equal(handler(event as never, 'ok'), 'OK')
  assert.deepEqual(calls, [{ senderId: SHELL_ID, args: ['ok'] }])
  assert.deepEqual(warnings, [])
})

test('the wrapper refuses a wrong sender before the handler runs, logs once and throws', () => {
  let ran = 0
  const warnings: string[] = []
  const handler = guardIpcHandler(
    'aster:test:secret',
    ['shell'],
    () => {
      ran += 1
      return 'leaked'
    },
    (line) => warnings.push(line)
  )
  const event = { sender: { id: LITTLE_ID }, frameId: 1, senderFrame: { url: LITTLE_URL, parent: null } }
  assert.throws(
    () => handler(event as never),
    (error: Error) => error.message === 'IPC sender is not allowed to call aster:test:secret'
  )
  assert.equal(ran, 0, 'the handler must not run for a refused sender')
  assert.equal(warnings.length, 1, 'one refusal is one log line')
  assert.match(warnings[0] ?? '', /aster:test:secret/)
  assert.match(warnings[0] ?? '', new RegExp(String(LITTLE_ID)))
  assert.match(warnings[0] ?? '', /little\.html/)
  assert.match(warnings[0] ?? '', /allowed: shell/)
})

test('async handlers keep working through the wrapper', async () => {
  const handler = guardIpcHandler('aster:test:async', ['shell'], async () => 'done', () => undefined)
  const event = { sender: { id: SHELL_ID }, frameId: 1, senderFrame: { url: SHELL_URL, parent: null } }
  assert.equal(await handler(event as never), 'done')
})

after(() => {
  shellOff()
  littleOff()
})
