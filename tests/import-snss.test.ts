/**
 * @kind regression
 *
 * A Chromium session file is an append-only command stream, and this test builds one by hand: two
 * windows, pinned and grouped tabs, a selected tab, a closed tab and a pruned navigation history. It pins
 * the three facts the import depends on - which tabs are open, which group each belongs to, and which tab
 * a window had selected - plus the rule that a truncated tail (a browser killed mid-write) keeps the rest.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { parseSnss } from '../src/main/import/snss'

const ints = (...values: number[]): Buffer => {
  const buffer = Buffer.alloc(values.length * 4)
  values.forEach((value, index) => buffer.writeInt32LE(value, index * 4))
  return buffer
}

const command = (id: number, payload: Buffer): Buffer => {
  const head = Buffer.alloc(3)
  head.writeUInt16LE(payload.length + 1, 0)
  head.writeUInt8(id, 2)
  return Buffer.concat([head, payload])
}

/** base::Pickle: a uint32 size header, then 4-byte aligned fields. */
const pickle = (body: Buffer): Buffer => {
  const head = Buffer.alloc(4)
  head.writeUInt32LE(body.length + 4, 0)
  return Buffer.concat([head, body])
}

const pad = (buffer: Buffer): Buffer => {
  const extra = (4 - (buffer.length % 4)) % 4
  return extra === 0 ? buffer : Buffer.concat([buffer, Buffer.alloc(extra)])
}

const text = (value: string): Buffer => {
  const bytes = Buffer.from(value, 'utf8')
  return pad(Buffer.concat([ints(bytes.length), bytes]))
}

const wideText = (value: string): Buffer => {
  const bytes = Buffer.from(value, 'utf16le')
  return pad(Buffer.concat([ints(value.length), bytes]))
}

const navigation = (tab: number, index: number, url: string, title: string): Buffer =>
  command(
    6,
    pickle(Buffer.concat([ints(tab, index), text(url), wideText(title)]))
  )

const session = (commands: Buffer[]): Buffer => {
  const head = Buffer.alloc(8)
  head.write('SNSS', 0, 'latin1')
  head.writeInt32LE(3, 4)
  return Buffer.concat([head, ...commands])
}

const groupToken = (high: bigint, low: bigint): Buffer => {
  const payload = Buffer.alloc(25)
  payload.writeInt32LE(10, 0) // tab id
  payload.writeBigUInt64LE(high, 8)
  payload.writeBigUInt64LE(low, 16)
  payload.writeUInt8(1, 24)
  return command(25, payload)
}

const groupMetadata = (high: bigint, low: bigint, title: string, color: number): Buffer => {
  const highBytes = Buffer.alloc(8)
  highBytes.writeBigUInt64LE(high)
  const lowBytes = Buffer.alloc(8)
  lowBytes.writeBigUInt64LE(low)
  return command(27, pickle(Buffer.concat([highBytes, lowBytes, wideText(title), Buffer.from([color, 0, 0, 0])])))
}

const pinned = (tab: number, value: boolean): Buffer => {
  const payload = Buffer.alloc(5)
  payload.writeInt32LE(tab, 0)
  payload.writeUInt8(value ? 1 : 0, 4)
  return command(12, payload)
}

test('windows, pinned tabs, groups and the selected tab survive the replay', () => {
  const buffer = session([
    command(0, ints(1, 10)), // tab 10 in window 1
    command(2, ints(10, 1)),
    navigation(10, 0, 'https://grouped.example', 'Grouped'),
    command(25, Buffer.concat([ints(10, 0), Buffer.alloc(8), Buffer.alloc(8), Buffer.from([0])])),
    groupToken(5n, 9n),
    groupMetadata(5n, 9n, 'Work', 1),
    command(0, ints(1, 11)),
    command(2, ints(11, 0)),
    navigation(11, 0, 'https://pinned.example', 'Pinned'),
    pinned(11, true),
    command(0, ints(1, 12)),
    command(2, ints(12, 2)),
    navigation(12, 0, 'chrome://settings', 'Internal'),
    command(8, ints(1, 1)), // window 1 selected tab index 1
    command(9, ints(1, 0))
  ])
  const windows = parseSnss(buffer)
  assert.equal(windows.length, 1)
  const window = windows[0]
  assert.ok(window !== undefined)
  assert.deepEqual(
    window.tabs.map((tab) => [tab.url, tab.pinned]),
    [
      ['https://pinned.example', true],
      ['https://grouped.example', false]
    ]
  )
  // A pinned tab is in no group; the grouped one keeps its title and colour.
  assert.equal(window.tabs[0]?.group, undefined)
  assert.equal(window.tabs[1]?.group?.title, 'Work')
  assert.equal(window.tabs[1]?.group?.colorIndex, 1)
  assert.equal(window.activeIndex, 1)
})

test('a closed tab and a closed window are left out; a non-normal window is left out too', () => {
  const buffer = session([
    command(0, ints(1, 20)),
    navigation(20, 0, 'https://closed.example', 'Closed'),
    command(16, ints(20)),
    command(0, ints(2, 21)),
    navigation(21, 0, 'https://devtools.example', 'Devtools'),
    command(9, ints(2, 3)),
    command(0, ints(3, 22)),
    navigation(22, 0, 'https://open.example', 'Open'),
    command(17, ints(3))
  ])
  assert.deepEqual(parseSnss(buffer), [])
})

test('pruning navigations renumbers the rest and keeps the selected entry valid', () => {
  const buffer = session([
    command(0, ints(1, 30)),
    navigation(30, 0, 'https://a.example', 'A'),
    navigation(30, 1, 'https://b.example', 'B'),
    navigation(30, 2, 'https://c.example', 'C'),
    command(7, ints(30, 2)), // selected C
    command(24, ints(30, 1, 1)), // remove B
    command(8, ints(1, 0))
  ])
  const window = parseSnss(buffer)[0]
  assert.ok(window !== undefined)
  assert.equal(window.tabs[0]?.url, 'https://c.example')
})

test('a truncated tail keeps everything written before it', () => {
  const complete = session([
    command(0, ints(1, 40)),
    navigation(40, 0, 'https://kept.example', 'Kept')
  ])
  const truncated = Buffer.concat([complete, Buffer.from([0x40, 0x00, 0x06])])
  const window = parseSnss(truncated)[0]
  assert.equal(window?.tabs[0]?.url, 'https://kept.example')
})

test('a file that is not a session is refused, not guessed at', () => {
  assert.throws(() => parseSnss(Buffer.from('not a session')), /Not a session file/)
  const wrongVersion = Buffer.alloc(8)
  wrongVersion.write('SNSS', 0, 'latin1')
  wrongVersion.writeInt32LE(2, 4)
  assert.throws(() => parseSnss(wrongVersion), /version 2/)
})
