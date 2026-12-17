/**
 * A local OpenAI-compatible streaming server for Lane A's fake-provider proofs.
 *
 * It records every request body (so a test can assert the tool declarations and system prompt the
 * SDK actually sent) and answers each request from a scripted round: either assistant text, one or
 * more tool calls, or text followed by tool calls in the same assistant message.
 */
import { createServer, type Server } from 'node:http'

export type AnyRecord = Record<string, unknown>

export interface FakeToolCall {
  id: string
  name: string
  arguments: AnyRecord
}

export interface FakeProviderRound {
  text?: string
  toolCalls?: FakeToolCall[]
}

export interface FakePiProvider {
  baseUrl: string
  bodies: AnyRecord[]
  close: () => Promise<void>
}

const NL = String.fromCharCode(10)

const chunk = (delta: AnyRecord, finish: string | null): string =>
  'data: ' +
  JSON.stringify({
    id: 'chatcmpl-fake',
    object: 'chat.completion.chunk',
    created: 1,
    model: 'fake-model',
    choices: [{ index: 0, delta, finish_reason: finish }]
  }) +
  NL +
  NL

export const startFakePiProvider = async (
  script: FakeProviderRound[] | ((body: AnyRecord, index: number) => FakeProviderRound)
): Promise<FakePiProvider> => {
  const bodies: AnyRecord[] = []
  let index = 0
  const server: Server = createServer((request, response) => {
    const chunks: Buffer[] = []
    request.on('data', (part: Buffer) => chunks.push(part))
    request.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as AnyRecord
      bodies.push(body)
      const round = typeof script === 'function' ? script(body, index) : (script[index] ?? { text: 'ok' })
      index += 1
      response.writeHead(200, { 'content-type': 'text/event-stream', connection: 'close' })
      const toolCalls = round.toolCalls ?? []
      if (round.text !== undefined && round.text !== '') {
        response.write(chunk({ role: 'assistant', content: round.text }, toolCalls.length > 0 ? null : 'stop'))
      }
      if (toolCalls.length > 0) {
        const deltas = toolCalls.map((call, callIndex) => ({
          index: callIndex,
          id: call.id,
          type: 'function',
          function: { name: call.name, arguments: JSON.stringify(call.arguments) }
        }))
        response.write(chunk({ role: 'assistant', tool_calls: deltas }, 'tool_calls'))
      }
      response.write('data: [DONE]' + NL + NL)
      response.end()
    })
  })
  const listening = Promise.withResolvers<void>()
  server.listen(0, '127.0.0.1', listening.resolve)
  await listening.promise
  const address = server.address()
  if (address === null || typeof address !== 'object') throw new Error('fake provider did not bind a port')
  return {
    baseUrl: 'http://127.0.0.1:' + address.port + '/v1',
    bodies,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections()
        server.close(() => resolve())
      })
  }
}

export const requestToolNames = (body: AnyRecord): string[] => {
  const tools = Array.isArray(body.tools) ? body.tools : []
  return tools.flatMap((tool) => {
    if (typeof tool !== 'object' || tool === null) return []
    const record = tool as AnyRecord
    const fn = record.function
    if (typeof record.name === 'string') return [record.name]
    if (typeof fn === 'object' && fn !== null && typeof (fn as AnyRecord).name === 'string') {
      return [(fn as AnyRecord).name as string]
    }
    return []
  })
}
