/**
 * @kind behavior
 *
 * The copies that make `read_response` answer after the renderer has let a body go. Four promises, each
 * one a way this cache could be wrong rather than a property of the code that implements it:
 *
 *   - a 92 KB JSON read one second late says what it would have said at t≈0: the same 32 KB, cut, with the
 *     whole length beside it (#81's P1). "No body" here would be the one-second window winning;
 *   - the copy taken for that body is **the same string** a live read returns, not merely the same fields -
 *     a cache that says `truncated:true, fullLength:92032` over a differently-cut body would describe one
 *     request two ways;
 *   - the ninth body pushes out the first, and it is the *oldest* that goes: evicting the largest would
 *     keep the small bodies the renderer holds for minutes anyway and drop the ones this exists for;
 *   - with the copies turned off, the same read goes back to saying "not readable" - which is what makes
 *     P1 evidence about the cache instead of evidence about the fixture.
 *
 * The fake target is a plain object, same as `network-log.test.ts`: no Electron, because the contract is
 * this module's own.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  NETWORK_BODY_MAX,
  NETWORK_RING_SIZE,
  NetworkLog,
  PREFETCH_BODY_MAX,
  PREFETCH_ENTRIES,
  PREFETCH_SKIP_ABOVE,
  type NetworkTarget
} from '../src/main/network-log.js'

class FakeTarget implements NetworkTarget {
  attached = false
  destroyed = false
  /** When true, the renderer has let go of every body: what a late read actually meets. */
  bodiesGone = false
  /** Request ids whose `getResponseBody` never answers: a renderer that stopped responding. */
  readonly hung = new Set<string>()
  commands: string[] = []
  bodies = new Map<string, { body: string; base64Encoded: boolean }>()
  private messageListeners: Array<(event: unknown, method: string, params: unknown) => void> = []

  url = 'https://shop.example/list'

  isDestroyed(): boolean {
    return this.destroyed
  }

  getURL(): string {
    return this.url
  }

  once(): unknown {
    return this
  }

  removeListener(): unknown {
    return this
  }

  readonly debugger = {
    isAttached: (): boolean => this.attached,
    attach: (): void => {
      this.attached = true
    },
    detach: (): void => {
      this.attached = false
    },
    sendCommand: (method: string, params?: unknown): Promise<unknown> => {
      this.commands.push(method)
      if (method !== 'Network.getResponseBody') return Promise.resolve({})
      if (this.bodiesGone) return Promise.reject(new Error('No resource with given identifier found'))
      const requestId = (params as { requestId?: string } | undefined)?.requestId ?? ''
      if (this.hung.has(requestId)) return new Promise<never>(() => undefined)
      const body = this.bodies.get(requestId)
      if (body === undefined) return Promise.reject(new Error('No resource with given identifier found'))
      return Promise.resolve(body)
    },
    on: (_event: 'message', listener: (event: unknown, method: string, params: unknown) => void): void => {
      this.messageListeners.push(listener)
    },
    removeListener: (): void => {}
  }
}

const json = (chars: number): string => `{"d":"${'x'.repeat(Math.max(0, chars - 8))}"}`

/** Drive one kept request through the three events CDP sends, the way a page's own XHR does. */
const response = (
  log: NetworkLog,
  target: FakeTarget,
  tabId: number,
  requestId: string,
  options: { body: string; mimeType?: string; type?: string; encodedDataLength?: number } = { body: '{}' }
): void => {
  const encodedDataLength = options.encodedDataLength ?? options.body.length
  log.handleEvent(tabId, 'Network.requestWillBeSent', {
    requestId,
    type: options.type ?? 'XHR',
    wallTime: 1_700_000_000,
    request: { url: `https://shop.example/api/${requestId}`, method: 'GET', headers: {} }
  })
  log.handleEvent(tabId, 'Network.responseReceived', {
    requestId,
    response: { status: 200, mimeType: options.mimeType ?? 'application/json; charset=utf-8', headers: {} }
  })
  log.handleEvent(tabId, 'Network.loadingFinished', { requestId, encodedDataLength })
}

test('a body the renderer let go of is still readable, and says where the cut is', async () => {
  const target = new FakeTarget()
  const log = new NetworkLog()
  log.watch(1, target)
  const big = json(92_032)
  target.bodies.set('big', { body: big, base64Encoded: false })
  response(log, target, 1, 'big', { body: big })
  await log.prefetchIdle(1, target)

  const live = await log.read(1, target, 'big', 'response', NETWORK_BODY_MAX)
  target.bodiesGone = true
  const late = await log.read(1, target, 'big', 'response', NETWORK_BODY_MAX)

  assert.equal(late.note, undefined, 'a late read must not report the body as unreadable')
  assert.equal(late.body.length, NETWORK_BODY_MAX)
  assert.equal(late.fullLength, 92_032, 'the cut must be declared with the whole length, not the copy length')
  assert.equal(late.truncated, true)
  assert.equal(late.returnedLength, NETWORK_BODY_MAX)
  // The copy has to reproduce the live answer, not merely look like it field by field.
  assert.equal(late.body, live.body)
  assert.equal(late.fullLength, live.fullLength)
  assert.equal(late.truncated, live.truncated)
})

test('the ninth body pushes out the oldest, and the oldest then reads as unreadable', async () => {
  const target = new FakeTarget()
  const log = new NetworkLog()
  log.watch(1, target)
  for (let index = 0; index < PREFETCH_ENTRIES + 1; index += 1) {
    const body = json(200 + index)
    target.bodies.set(`r${index}`, { body, base64Encoded: false })
    response(log, target, 1, `r${index}`, { body })
    await log.prefetchIdle(1, target)
  }

  const kept = log.prefetchedOf(1, target)
  assert.equal(kept.size, PREFETCH_ENTRIES)
  assert.deepEqual(
    [...kept.keys()],
    Array.from({ length: PREFETCH_ENTRIES }, (_, index) => `r${index + 1}`),
    'the oldest copy should be the one that went'
  )

  target.bodiesGone = true
  const evicted = await log.read(1, target, 'r0', 'response', NETWORK_BODY_MAX)
  assert.match(evicted.note ?? '', /不可读/, 'a body that was pushed out must say so, not return empty text')
  assert.equal(evicted.body, '')
  const newest = await log.read(1, target, `r${PREFETCH_ENTRIES}`, 'response', NETWORK_BODY_MAX)
  assert.equal(newest.note, undefined)
  assert.equal(newest.body, json(200 + PREFETCH_ENTRIES))
})

test('only JSON payloads from XHR and fetch are copied, so the cache is not filled with pages', async () => {
  const target = new FakeTarget()
  const log = new NetworkLog()
  log.watch(1, target)
  target.bodies.set('page', { body: json(400), base64Encoded: false })
  target.bodies.set('html', { body: json(400), base64Encoded: false })
  target.bodies.set('style', { body: json(400), base64Encoded: false })
  response(log, target, 1, 'page', { body: json(400), type: 'Document' })
  response(log, target, 1, 'html', { body: json(400), mimeType: 'text/html' })
  response(log, target, 1, 'style', { body: json(400), type: 'Stylesheet' })
  await log.prefetchIdle(1, target)

  assert.equal(log.prefetchedOf(1, target).size, 0)
  const commands = target.commands.filter((method) => method === 'Network.getResponseBody')
  assert.equal(commands.length, 0, 'no copy should even be attempted for these')
})

test('a body above the skip ceiling is not copied at all', async () => {
  const target = new FakeTarget()
  const log = new NetworkLog()
  log.watch(1, target)
  const huge = json(64 * 1024)
  target.bodies.set('huge', { body: huge, base64Encoded: false })
  response(log, target, 1, 'huge', { body: huge, encodedDataLength: PREFETCH_SKIP_ABOVE + 1 })
  await log.prefetchIdle(1, target)

  assert.equal(log.prefetchedOf(1, target).size, 0)
  assert.equal(target.commands.filter((method) => method === 'Network.getResponseBody').length, 0)
})

test('with the copies turned off the same read goes back to saying it is unreadable', async () => {
  const target = new FakeTarget()
  const log = new NetworkLog(NETWORK_RING_SIZE, 0)
  log.watch(1, target)
  const big = json(92_032)
  target.bodies.set('big', { body: big, base64Encoded: false })
  response(log, target, 1, 'big', { body: big })
  await log.prefetchIdle(1, target)
  assert.equal(log.prefetchedOf(1, target).size, 0)

  target.bodiesGone = true
  const late = await log.read(1, target, 'big', 'response', NETWORK_BODY_MAX)
  assert.match(late.note ?? '', /不可读/, 'this is the shape P1 is measured against')
  assert.equal(late.body, '')
})

test('a copy that never answers gives its slot back, so the next body is still copied', async () => {
  const target = new FakeTarget()
  const log = new NetworkLog(NETWORK_RING_SIZE, PREFETCH_ENTRIES, 20)
  log.watch(1, target)
  target.hung.add('stuck')
  target.bodies.set('stuck', { body: json(500), base64Encoded: false })
  response(log, target, 1, 'stuck', { body: json(500) })
  assert.equal(log.prefetchInFlight(1, target), 1)
  const started = Date.now()
  await log.prefetchIdle(1, target)
  // It has to be the ceiling that ended the wait, not the promise: an instantaneous return here would mean
  // the copy was dropped for some other reason and this test would be evidence of the wrong thing. If the
  // ceiling is removed entirely, `prefetchIdle` never resolves and the run names this test instead.
  assert.ok(Date.now() - started >= 15, 'the abandoned copy should have been waited on, then given up')

  // The hung copy is abandoned rather than left holding a slot: without the ceiling this would sit at 1
  // and, six such responses later, end this tab's pre-fetching with nothing to show for it.
  assert.equal(log.prefetchInFlight(1, target), 0)
  assert.equal(log.prefetchedOf(1, target).has('stuck'), false)

  const body = json(600)
  target.bodies.set('next', { body, base64Encoded: false })
  response(log, target, 1, 'next', { body })
  await log.prefetchIdle(1, target)
  assert.equal(log.prefetchedOf(1, target).get('next')?.text, body)
})

test('a new collection starts with no copies left over', async () => {
  const target = new FakeTarget()
  const log = new NetworkLog()
  log.watch(1, target)
  const body = json(300)
  target.bodies.set('old', { body, base64Encoded: false })
  response(log, target, 1, 'old', { body })
  await log.prefetchIdle(1, target)
  assert.equal(log.prefetchedOf(1, target).size, 1)

  log.start(1, target, undefined)
  assert.equal(log.prefetchedOf(1, target).size, 0)
})

test('a copy is cut at PREFETCH_BODY_MAX and still remembers the whole length', async () => {
  const target = new FakeTarget()
  const log = new NetworkLog()
  log.watch(1, target)
  const big = json(200_000)
  target.bodies.set('big', { body: big, base64Encoded: false })
  response(log, target, 1, 'big', { body: big })
  await log.prefetchIdle(1, target)

  const kept = log.prefetchedOf(1, target).get('big')
  assert.equal(kept?.text.length, PREFETCH_BODY_MAX)
  assert.equal(kept?.totalChars, 200_000)
  assert.equal(kept?.binary, false)
})
