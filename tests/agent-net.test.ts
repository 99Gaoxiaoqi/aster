import test from 'node:test'
import assert from 'node:assert/strict'

test('agentFetch relays headers and streamed chunks through the parent port', async () => {
  const posted: any[] = []
  const fakePort = {
    handlers: [] as Array<(event: { data: unknown }) => void>,
    on(_event: string, listener: (event: { data: unknown }) => void) { this.handlers.push(listener) },
    postMessage(message: unknown) {
      posted.push(message)
      if ((message as any).type === 'fetch') {
        const id = (message as any).id
        setImmediate(() => {
          const emit = (value: unknown) => this.handlers.forEach((handler) => handler({ data: value }))
          emit({ type: 'fetchHeaders', id, status: 200, statusText: 'OK', url: 'https://x.test/', headers: { 'content-type': 'text/plain' } })
          emit({ type: 'fetchChunk', id, chunkBase64: Buffer.from('hello ').toString('base64') })
          emit({ type: 'fetchChunk', id, chunkBase64: Buffer.from('world').toString('base64') })
          emit({ type: 'fetchEnd', id, truncated: false })
        })
      }
    }
  }
  ;(process as unknown as { parentPort?: unknown }).parentPort = fakePort
  const path = require.resolve('../src/agent/net')
  delete require.cache[path]
  const { agentFetch } = require(path) as typeof import('../src/agent/net')
  const response = await agentFetch('https://x.test/', { headers: { accept: 'text/plain' } })
  assert.equal(response.status, 200)
  assert.equal(await response.text(), 'hello world')
  const request = posted.find((message) => message.type === 'fetch')
  assert.equal(request.request.headers.accept, 'text/plain')
  delete (process as unknown as { parentPort?: unknown }).parentPort
})

test('cancelling an agent response forwards fetchAbort and ignores late chunks', async () => {
  const posted: any[] = []
  const fakePort = {
    handlers: [] as Array<(event: { data: unknown }) => void>,
    on(_event: string, listener: (event: { data: unknown }) => void) { this.handlers.push(listener) },
    postMessage(message: any) {
      posted.push(message)
      if (message.type === 'fetch') {
        setImmediate(() => {
          this.handlers.forEach((handler) => handler({ data: { type: 'fetchHeaders', id: message.id, status: 200, statusText: 'OK', url: 'https://x.test/', headers: {} } }))
        })
      }
    }
  }
  ;(process as unknown as { parentPort?: unknown }).parentPort = fakePort
  const path = require.resolve('../src/agent/net')
  delete require.cache[path]
  const { agentFetch } = require(path) as typeof import('../src/agent/net')
  try {
    const response = await agentFetch('https://x.test/')
    await response.body?.cancel()
    assert.equal(posted.some((message) => message.type === 'fetchAbort'), true)
    assert.doesNotThrow(() => fakePort.handlers.forEach((handler) => handler({ data: { type: 'fetchChunk', id: posted.find((m) => m.type === 'fetch').id, chunkBase64: '' } })))
  } finally {
    delete (process as unknown as { parentPort?: unknown }).parentPort
  }
})
