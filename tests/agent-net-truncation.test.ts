import test from 'node:test'
import assert from 'node:assert/strict'

test('agentFetch marks a truncated wire response so fetch_page knows the body was cut', async () => {
  const handlers: Array<(event: { data: unknown }) => void> = []
  const fakePort = {
    on(_event: string, listener: (event: { data: unknown }) => void) { handlers.push(listener) },
    postMessage(message: any) {
      if (message.type !== 'fetch') return
      const id = message.id
      setImmediate(() => {
        const emit = (value: unknown) => handlers.forEach((handler) => handler({ data: value }))
        emit({ type: 'fetchHeaders', id, status: 200, statusText: 'OK', url: 'https://x.test/big', headers: {} })
        emit({ type: 'fetchChunk', id, chunkBase64: Buffer.from('partial').toString('base64') })
        emit({ type: 'fetchEnd', id, truncated: true })
      })
    }
  }
  ;(process as unknown as { parentPort?: unknown }).parentPort = fakePort
  const path = require.resolve('../src/agent/net')
  delete require.cache[path]
  const net = require(path) as typeof import('../src/agent/net')
  try {
    const response = await net.agentFetch('https://x.test/big')
    assert.equal(await response.text(), 'partial')
    assert.equal(net.wasAgentResponseTruncated(response), true)
  } finally {
    delete (process as unknown as { parentPort?: unknown }).parentPort
  }
})
