/**
 * @kind behavior
 *
 * The dialog record has to keep two counts apart, and that is the whole point: `opened` is history,
 * `open` is state. C20's injection is "answer the dialog automatically" - the page then unblocks and
 * `open` drops to 0 while `opened` stays 1, which is exactly how the test tells recording from
 * handling. A single counter would make those two behaviours identical.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { DialogLog } from '../src/main/interaction/dialog-log.js'

type Listener = (event: unknown, method: string, params: unknown) => void

/** A target that behaves like `webContents.debugger` without Electron. */
const fakeTarget = (
  options: { attached?: boolean; attachError?: string; enableError?: string } = {}
) => {
  const listeners = new Set<Listener>()
  let attached = options.attached === true
  const sent: string[] = []
  const detached = { count: 0 }
  return {
    listeners,
    sent,
    detached,
    get attached() {
      return attached
    },
    target: {
      isDestroyed: () => false,
      getURL: () => 'https://example.test/cart',
      debugger: {
        isAttached: () => attached,
        attach: () => {
          if (options.attachError !== undefined) throw new Error(options.attachError)
          attached = true
        },
        detach: () => {
          detached.count += 1
          attached = false
        },
        sendCommand: async (method: string) => {
          sent.push(method)
          if (options.enableError !== undefined) throw new Error(options.enableError)
          return {}
        },
        on: (_event: 'message', listener: Listener) => listeners.add(listener),
        removeListener: (_event: 'message', listener: Listener) => listeners.delete(listener)
      }
    }
  }
}

const emit = (box: ReturnType<typeof fakeTarget>, method: string, params: unknown): void => {
  for (const listener of box.listeners) listener({}, method, params)
}

test('an opening dialog is recorded and reported as open; a close keeps it in the history', async () => {
  const box = fakeTarget()
  const log = new DialogLog()
  log.watch(7, box.target)
  emit(box, 'Page.javascriptDialogOpening', {
    type: 'confirm',
    message: 'Delete this item?',
    url: 'https://example.test/cart'
  })
  const opened = await log.report(7)
  assert.deepEqual({ available: opened.available, opened: opened.opened, open: opened.open }, {
    available: true,
    opened: 1,
    open: 1
  })
  assert.equal(opened.recent[0]?.message, 'Delete this item?')
  emit(box, 'Page.javascriptDialogClosed', {})
  const closed = await log.report(7)
  // The page is free again, but the record is not erased: "it happened" and "it is blocking" differ.
  assert.deepEqual({ opened: closed.opened, open: closed.open, lastOpen: closed.recent[0]?.open }, {
    opened: 1,
    open: 0,
    lastOpen: false
  })
})

test('a tab nobody watched is unavailable with a reason, not a zero count', async () => {
  const log = new DialogLog()
  const report = await log.report(99)
  assert.equal(report.available, false)
  assert.ok((report.reason ?? '').length > 5)
})

test('attach and Page.enable failures are reported, never swallowed', async () => {
  const attachFailed = fakeTarget({ attachError: 'Cannot attach to a destroyed page' })
  const log = new DialogLog()
  log.watch(1, attachFailed.target)
  const first = await log.report(1)
  assert.equal(first.available, false)
  assert.match(first.reason ?? '', /Cannot attach/)

  const enableFailed = fakeTarget({ enableError: 'Page domain unavailable' })
  log.watch(2, enableFailed.target)
  const second = await log.report(2)
  assert.equal(second.available, false)
  assert.match(second.reason ?? '', /Page domain unavailable/)
})

test('watching never answers a dialog: no handleJavaScriptDialog, and no detach of someone else’s debugger', async () => {
  const box = fakeTarget()
  const log = new DialogLog()
  log.watch(3, box.target)
  emit(box, 'Page.javascriptDialogOpening', { type: 'beforeunload', message: '', url: 'https://example.test/' })
  await log.report(3)
  log.forget(3)
  assert.deepEqual(box.sent, ['Page.enable'])
  assert.equal(box.detached.count, 0)
  assert.equal(box.listeners.size, 0)
})

test('watch is idempotent per tab, and a second target replaces the first', async () => {
  const first = fakeTarget()
  const second = fakeTarget({ attached: true })
  const log = new DialogLog()
  log.watch(4, first.target)
  log.watch(4, first.target)
  log.watch(4, second.target)
  emit(first, 'Page.javascriptDialogOpening', { type: 'alert', message: 'old', url: '' })
  emit(second, 'Page.javascriptDialogOpening', { type: 'alert', message: 'new', url: '' })
  const report = await log.report(4)
  assert.equal(report.opened, 1)
  assert.equal(report.recent[0]?.message, 'new')
  assert.equal(first.listeners.size, 0)
})
