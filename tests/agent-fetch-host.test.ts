/** Agent network broker: main sends headers and chunks through Electron's session stack. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { AgentHost } from '../src/main/agent-host'
import type { AgentBrowser } from '../src/main/browser-router'
import type { Interaction } from '../src/main/interaction/session'
import type { SettingsStore } from '../src/main/settings-store'

const hostWithChild = (): { host: AgentHost; posted: any[] } => {
  const posted: any[] = []
  const host = new AgentHost({} as AgentBrowser, {} as SettingsStore, () => undefined, null, {} as Interaction)
  ;(host as unknown as { child: unknown }).child = { postMessage: (message: unknown) => posted.push(message) }
  return { host, posted }
}

test('agent fetch relays headers and streamed chunks and strips Set-Cookie', async () => {
  const { host, posted } = hostWithChild()
  const controller = new AbortController()
  const fakeFetch = async (_input: string, init: RequestInit): Promise<Response> => {
    assert.equal(init.method, 'POST')
    assert.equal(init.body, 'query=aster')
    assert.deepEqual(init.headers, { accept: 'text/event-stream' })
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(new TextEncoder().encode('data: one\n\n'))
        stream.enqueue(new TextEncoder().encode('data: two\n\n'))
        stream.close()
      }
    })
    return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream', 'set-cookie': 'session=secret' } })
  }
  await (host as unknown as { fetchForAgent: (...args: unknown[]) => Promise<void> }).fetchForAgent(
    7,
    { url: 'https://api.example.test/stream', method: 'POST', headers: { accept: 'text/event-stream' }, body: 'query=aster' },
    fakeFetch
  )
  const headers = posted.find((message) => message.type === 'fetchHeaders')
  assert.equal(headers.status, 200)
  assert.equal(headers.headers['content-type'], 'text/event-stream')
  assert.equal(headers.headers['set-cookie'], undefined)
  const chunks = posted.filter((message) => message.type === 'fetchChunk').map((message) => Buffer.from(message.chunkBase64, 'base64').toString())
  assert.deepEqual(chunks, ['data: one\n\n', 'data: two\n\n'])
  assert.equal(posted.at(-1).type, 'fetchEnd')
  assert.equal(posted.at(-1).truncated, false)
  assert.equal(controller.signal.aborted, false)
})

test('agent fetch refuses non-http and reports transport failure to the agent', async () => {
  const { host, posted } = hostWithChild()
  const call = (host as unknown as { fetchForAgent: (...args: unknown[]) => Promise<void> }).fetchForAgent
  await call.call(host, 8, { url: 'file:///etc/passwd' }, async () => new Response('nope'))
  assert.match(posted.at(-1).error, /Only http/)
  await call.call(host, 9, { url: 'https://x.test/', method: 'GET', body: 'x' }, async () => new Response('nope'))
  assert.match(posted.at(-1).error, /cannot carry a body/)
})

test('fetchAbort cancels the in-flight main request and reports the abort', async () => {
  const { host, posted } = hostWithChild()
  let seen: AbortSignal | undefined
  const pending = (host as unknown as { fetchForAgent: (...args: unknown[]) => Promise<void> }).fetchForAgent.call(
    host,
    10,
    { url: 'https://slow.test/' },
    async (_input: string, init: RequestInit) => {
      seen = init.signal ?? undefined
      return await new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('The request was aborted')), { once: true })
      })
    }
  )
  await new Promise((resolve) => setTimeout(resolve, 10))
  assert.equal(seen?.aborted, false)
  ;(host as unknown as { receive: (message: unknown) => void }).receive({ type: 'fetchAbort', id: 10 })
  await pending
  assert.equal(seen?.aborted, true)
  assert.equal(posted.at(-1).type, 'fetchError')
  assert.match(posted.at(-1).error, /aborted/)
})
