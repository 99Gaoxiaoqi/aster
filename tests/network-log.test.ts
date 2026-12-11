/**
 * @kind behavior
 *
 * The network evidence layer, driven through the same entry points Electron drives: CDP events in,
 * reads out. Four promises are tested here, and each one is a shape the product needs rather than a
 * property of the implementation:
 *
 *   - the ring forgets the oldest, not the newest: evidence is read now or not at all;
 *   - a cut body says it was cut and says how long the whole thing was, because "32 KB" that reads as
 *     the whole payload is the `missing` bug of #55 in a different costume;
 *   - a secret header arrives as a name, never as a value;
 *   - a tab that could not be attached is an error, never an empty list: "nothing was sent" and "I could
 *     not look" must not have the same answer.
 *
 * The fake target is a plain object - no Electron - because the module's contract is its own and the
 * main process is where it is wrong most easily.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  NETWORK_BODY_MAX,
  NETWORK_RING_SIZE,
  NetworkLog,
  cutBody,
  matchesPattern,
  readablePostData,
  redactHeaders,
  type NetworkTarget
} from '../src/main/network-log.js'

class FakeTarget implements NetworkTarget {
  attached = false
  destroyed = false
  attachError: string | null = null
  stallEnable = false
  commands: string[] = []
  bodies = new Map<string, { body: string; base64Encoded: boolean }>()
  private destroyedListeners: Array<() => void> = []
  private messageListeners: Array<(event: unknown, method: string, params: unknown) => void> = []

  url = 'about:blank'

  isDestroyed(): boolean {
    return this.destroyed
  }

  getURL(): string {
    return this.url
  }

  once(event: 'destroyed', listener: () => void): unknown {
    if (event === 'destroyed') this.destroyedListeners.push(listener)
    return this
  }

  removeListener(event: 'destroyed' | 'message', listener: (() => void) | ((event: unknown, method: string) => void)): unknown {
    if (event === 'destroyed') {
      this.destroyedListeners = this.destroyedListeners.filter((entry) => entry !== listener)
    } else {
      this.messageListeners = this.messageListeners.filter((entry) => entry !== listener)
    }
    return this
  }

  readonly debugger = {
    isAttached: (): boolean => this.attached,
    attach: (): void => {
      if (this.attachError !== null) throw new Error(this.attachError)
      this.attached = true
    },
    detach: (): void => {
      this.attached = false
    },
    sendCommand: (method: string): Promise<unknown> => {
      this.commands.push(method)
      if (method === 'Network.enable') return this.stallEnable ? new Promise(() => undefined) : Promise.resolve({})
      if (method === 'Network.getResponseBody') {
        const body = this.bodies.get('r1')
        if (body === undefined) return Promise.reject(new Error('No resource with given identifier found'))
        return Promise.resolve(body)
      }
      return Promise.resolve({})
    },
    on: (_event: 'message', listener: (event: unknown, method: string, params: unknown) => void): void => {
      this.messageListeners.push(listener)
    },
    removeListener: (
      _event: 'message',
      listener: (event: unknown, method: string, params: unknown) => void
    ): void => {
      this.messageListeners = this.messageListeners.filter((entry) => entry !== listener)
    }
  }
}

const request = (log: NetworkLog, tabId: number, overrides: Record<string, unknown> = {}): void => {
  log.handleEvent(tabId, 'Network.requestWillBeSent', {
    requestId: 'r1',
    type: 'XHR',
    wallTime: 1_700_000_000,
    request: { url: 'https://shop.example/api/search?q=0803', method: 'POST', headers: { 'Content-Type': 'application/json' } },
    ...overrides
  })
}

test('the ring keeps the newest 500 and the sequence never goes backwards', () => {
  const target = new FakeTarget()
  const log = new NetworkLog()
  log.watch(1, target)
  for (let index = 0; index < NETWORK_RING_SIZE + 3; index += 1) {
    request(log, 1, {
      requestId: `r${index}`,
      request: { url: `https://shop.example/api/${index}`, method: 'GET', headers: {} }
    })
  }
  const kept = log.entriesOf(1, target)
  assert.equal(kept.length, NETWORK_RING_SIZE)
  assert.equal(kept[0]?.seq, 4, 'the oldest three should have been dropped')
  assert.equal(kept.at(-1)?.seq, NETWORK_RING_SIZE + 3)
  // A cursor taken before the drop cannot resurrect an old entry as if it were new.
  const page = log.list(1, target, { afterSequence: 1 })
  assert.equal(page.entries[0]?.seq, 4)
})

test('only the document and XHR/fetch requests are kept, and the pattern filters what is stored', () => {
  const target = new FakeTarget()
  const log = new NetworkLog()
  log.start(1, target, '/api/')
  request(log, 1, { requestId: 'a', request: { url: 'https://shop.example/api/list', method: 'GET', headers: {} } })
  request(log, 1, { requestId: 'b', request: { url: 'https://shop.example/style.css', method: 'GET', headers: {} }, type: 'Stylesheet' })
  request(log, 1, { requestId: 'c', request: { url: 'https://shop.example/home', method: 'GET', headers: {} }, type: 'Document' })
  const kept = log.entriesOf(1, target)
  assert.deepEqual(kept.map((entry) => entry.requestId), ['a'], 'stylesheet kept or pattern ignored')
  assert.equal(matchesPattern('https://x/Api/y', 'api'), true)
  assert.equal(matchesPattern('https://x/y', 'api'), false)
})

test('start clears what was collected and reports how much it cleared', () => {
  const target = new FakeTarget()
  const log = new NetworkLog()
  log.watch(1, target)
  request(log, 1, {})
  request(log, 1, { requestId: 'r2' })
  const started = log.start(1, target, undefined)
  assert.equal(started.cleared, 2)
  assert.equal(started.attached, true)
  assert.equal(log.entriesOf(1, target).length, 0)
  assert.ok(target.commands.includes('Network.enable'))
  // A tab nobody watched yet: the first tool call attaches instead of answering an empty list.
  const late = new FakeTarget()
  assert.equal(log.start(9, late, 'api').attached, true)
  assert.equal(late.attached, true)
})

test('afterSequence returns only what arrived later, and says when more is waiting', () => {
  const target = new FakeTarget()
  const log = new NetworkLog()
  log.watch(1, target)
  for (let index = 1; index <= 5; index += 1) {
    request(log, 1, {
      requestId: `r${index}`,
      request: { url: `https://shop.example/api/${index}`, method: 'GET', headers: {} }
    })
  }
  const first = log.list(1, target, { limit: 2 })
  assert.deepEqual(first.entries.map((entry) => entry.seq), [1, 2])
  assert.equal(first.hasMore, true)
  assert.equal(first.latest, 5)
  const next = log.list(1, target, { afterSequence: first.cursor, limit: 10 })
  assert.deepEqual(next.entries.map((entry) => entry.seq), [3, 4, 5])
  assert.equal(next.hasMore, false)
  assert.equal(next.cursor, 5)
})

test('a cut body declares the cut and the whole length; request bodies are cut the same way', async () => {
  const target = new FakeTarget()
  const log = new NetworkLog()
  log.watch(1, target)
  const whole = 'x'.repeat(NETWORK_BODY_MAX + 100)
  target.bodies.set('r1', { body: whole, base64Encoded: false })
  request(log, 1, { request: { url: 'https://shop.example/api/list', method: 'POST', headers: {}, postData: 'q=1&page=2' } })
  log.handleEvent(1, 'Network.responseReceived', {
    requestId: 'r1',
    response: { status: 200, mimeType: 'application/json', headers: { 'Content-Type': 'application/json' } }
  })
  const response = await log.read(1, target, 'r1', 'response', NETWORK_BODY_MAX)
  assert.equal(response.truncated, true)
  assert.equal(response.fullLength, NETWORK_BODY_MAX + 100)
  assert.equal(response.returnedLength, NETWORK_BODY_MAX)
  assert.equal(response.body.length, NETWORK_BODY_MAX)
  assert.equal(response.status, 200)
  const sent = await log.read(1, target, 'r1', 'request', 3)
  assert.equal(sent.body, 'q=1')
  assert.equal(sent.truncated, true)
  assert.equal(sent.fullLength, 10)
  // The helper the tool relies on: a short body is not "truncated" by accident.
  assert.deepEqual(cutBody('abc', 3), { body: 'abc', truncated: false, fullLength: 3 })
})

test('secret header values never leave the process, and form secrets are hidden', async () => {
  const target = new FakeTarget()
  const log = new NetworkLog()
  log.watch(1, target)
  request(log, 1, {
    request: {
      url: 'https://shop.example/api/login',
      method: 'POST',
      headers: { Cookie: 'session=SECRET-COOKIE', Authorization: 'Bearer SECRET-TOKEN', Accept: 'application/json' },
      postData: 'user=me&password=SECRET-PASSWORD'
    }
  })
  log.handleEvent(1, 'Network.responseReceived', {
    requestId: 'r1',
    response: { status: 401, mimeType: 'application/json', headers: { 'Set-Cookie': 'session=SECRET-SET-COOKIE' } }
  })
  const sent = await log.read(1, target, 'r1', 'request', NETWORK_BODY_MAX)
  const received = await log.read(1, target, 'r1', 'response', NETWORK_BODY_MAX)
  const text = JSON.stringify([sent, received])
  for (const secret of ['SECRET-COOKIE', 'SECRET-TOKEN', 'SECRET-SET-COOKIE', 'SECRET-PASSWORD']) {
    assert.equal(text.includes(secret), false, `${secret} leaked`)
  }
  assert.ok(sent.headers.some((header) => header.name.toLowerCase() === 'cookie' && header.value === '[hidden]'))
  assert.ok(sent.headers.some((header) => header.name.toLowerCase() === 'accept' && header.value === 'application/json'))
  assert.equal(readablePostData(undefined), undefined)
  assert.deepEqual(redactHeaders(null), [])
})

test('a tab that cannot be attached is an error, not an empty list', () => {
  const target = new FakeTarget()
  target.attachError = 'Another debugger is already attached'
  const log = new NetworkLog()
  log.watch(7, target)
  assert.throws(
    () => log.list(7, target, {}),
    (error: unknown) => {
      assert.ok(error instanceof Error)
      assert.match(error.message, /无法附加网络采集/)
      assert.match(error.message, /Another debugger is already attached/)
      return true
    }
  )
  const gone = new FakeTarget()
  gone.destroyed = true
  log.watch(8, gone)
  assert.throws(() => log.list(8, gone, {}), /无法附加网络采集/, 'a closed tab must not answer []')
})

test('a response the renderer no longer holds is reported, not returned as an empty body', async () => {
  const target = new FakeTarget()
  const log = new NetworkLog()
  log.watch(1, target)
  request(log, 1, {})
  // No body registered for r1: CDP refuses, exactly as it does after a navigation.
  const read = await log.read(1, target, 'r1', 'response', NETWORK_BODY_MAX)
  assert.equal(read.body, '')
  assert.match(read.note ?? '', /响应体不可读/)
  assert.match(read.note ?? '', /No resource with given identifier found/)
  await assert.rejects(
    () => log.read(1, target, 'r404', 'response', NETWORK_BODY_MAX),
    /找不到 requestId r404/
  )
})

test('warm is bounded and returns normally, and the tool then says why it was not watching', { timeout: 5_000 }, async () => {
  const stalled = new FakeTarget()
  // A webContents that never commits can leave Network.enable unanswered (measured by a reviewer: a page
  // with no renderer never answers). The page must still open and the tool must say so.
  stalled.stallEnable = true
  const log = new NetworkLog()
  const started = Date.now()
  await log.warm(1, stalled, 20)
  assert.ok(Date.now() - started < 1_000, 'warm waited past its own ceiling')
  const list = log.list(1, stalled, {})
  assert.equal(list.available, false)
  assert.match(list.reason ?? '', /Network.enable 在 20 ms 内没有应答/)
  assert.equal(list.entries.length, 0)
  // Control: an enable that answers is live, so the state above is a failure and not the default.
  const healthyTarget = new FakeTarget()
  const healthy = new NetworkLog()
  await healthy.warm(2, healthyTarget, 200)
  assert.equal(healthy.list(2, healthyTarget, {}).available, true)
})

test('a page that loaded before collection was live says so instead of looking empty', () => {
  const target = new FakeTarget()
  target.url = 'https://shop.example/list'
  const log = new NetworkLog()
  // A restored tab: the document committed before this process started collecting.
  log.watch(3, target)
  const restored = log.list(3, target, {})
  assert.equal(restored.entries.length, 0)
  assert.match(restored.note ?? '', /主文档在采集开始/)
  assert.equal(typeof restored.collectingSince, 'string')
  // Once the document was seen, the note is gone: a captured load is not a gap.
  const fresh = new FakeTarget()
  fresh.url = 'https://shop.example/list'
  const second = new NetworkLog()
  second.watch(4, fresh)
  request(second, 4, { type: 'Document', request: { url: 'https://shop.example/list', method: 'GET', headers: {} } })
  assert.equal(second.list(4, fresh, {}).note, undefined)
  // A tab that has not navigated yet has nothing to warn about.
  assert.equal(second.list(5, new FakeTarget(), {}).note, undefined)
})

test('the destroyed tab drops its buffer and a new contents starts clean', () => {
  const target = new FakeTarget()
  const log = new NetworkLog()
  log.watch(1, target)
  request(log, 1, {})
  const replacement = new FakeTarget()
  log.watch(1, replacement)
  assert.equal(log.attached(1), true)
  // The old page's evidence is not the new page's evidence.
  assert.equal(log.entriesOf(1, replacement).length, 0)
})
