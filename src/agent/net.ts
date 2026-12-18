/**
 * The agent process's HTTP client.
 *
 * Node's fetch has its own DNS and socket stack and therefore bypasses Electron's session proxy. This
 * sends the request to main, which calls the default session's Chromium `fetch`. Response chunks are
 * relayed as they arrive, so streaming model replies and SSE are not buffered until the end.
 */
import type { AgentFetchRequest } from '../shared/agent-protocol'

interface UtilityPort {
  on(event: 'message', listener: (event: { data: unknown }) => void): void
  postMessage(message: unknown): void
}

interface Pending {
  resolve: (response: Response) => void
  reject: (error: Error) => void
  chunks: Uint8Array[]
  controller: ReadableStreamDefaultController<Uint8Array> | null
  response: Response | null
  closed: boolean
  failed: boolean
  signal?: AbortSignal
  onAbort?: () => void
}

const port = (process as typeof process & { parentPort?: UtilityPort }).parentPort
const localFetch = globalThis.fetch.bind(globalThis)
const pending = new Map<number, Pending>()
const truncatedResponses = new WeakSet<Response>()
let nextId = 1

const toBytes = (base64: string): Uint8Array => new Uint8Array(Buffer.from(base64, 'base64'))

const cleanup = (id: number, entry: Pending): void => {
  pending.delete(id)
  if (entry.signal !== undefined && entry.onAbort !== undefined) {
    entry.signal.removeEventListener('abort', entry.onAbort)
  }
}

port?.on('message', (event) => {
  const message = event.data as {
    type?: string
    id?: number
    status?: number
    statusText?: string
    url?: string
    headers?: Record<string, string>
    chunkBase64?: string
    truncated?: boolean
    error?: string
  }
  if (typeof message?.id !== 'number') return
  const entry = pending.get(message.id)
  if (entry === undefined) return
  if (message.type === 'fetchHeaders') {
    const headers = new Headers(message.headers ?? {})
    const status = message.status ?? 0
    const nullBody = status === 204 || status === 205 || status === 304
    if (nullBody) {
      const response = new Response(null, { status, statusText: message.statusText ?? '', headers })
      try {
        Object.defineProperty(response, 'url', { value: message.url ?? '' })
      } catch {
        // Informational.
      }
      cleanup(message.id, entry)
      entry.resolve(response)
      return
    }
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        entry.controller = controller
        for (const chunk of entry.chunks.splice(0)) controller.enqueue(chunk)
        if (entry.failed) controller.error(new Error('Network response failed'))
        else if (entry.closed) controller.close()
      },
      cancel() {
        port?.postMessage({ type: 'fetchAbort', id: message.id })
        cleanup(message.id ?? -1, entry)
      }
    })
    const response = new Response(stream, { status, statusText: message.statusText ?? '', headers })
    try {
      Object.defineProperty(response, 'url', { value: message.url ?? '' })
    } catch {
      // Informational.
    }
    entry.response = response
    entry.resolve(response)
    if (entry.closed) cleanup(message.id, entry)
    return
  }
  if (message.type === 'fetchChunk') {
    const bytes = toBytes(message.chunkBase64 ?? '')
    if (entry.controller !== null) entry.controller.enqueue(bytes)
    else entry.chunks.push(bytes)
    return
  }
  if (message.type === 'fetchEnd') {
    entry.closed = true
    if (message.truncated === true && entry.response !== null) truncatedResponses.add(entry.response)
    if (entry.controller !== null) {
      entry.controller.close()
      cleanup(message.id, entry)
    }
    return
  }
  if (message.type === 'fetchError') {
    const error = new Error(message.error ?? 'Network request failed')
    entry.failed = true
    if (entry.controller !== null) {
      entry.controller.error(error)
      cleanup(message.id, entry)
    } else {
      cleanup(message.id, entry)
      entry.reject(error)
    }
  }
})

export async function agentFetch(input: string | URL | Request, init: RequestInit = {}): Promise<Response> {
  const activePort = port
  if (activePort === undefined) {
    const current = globalThis.fetch
    return (current === agentFetch ? localFetch : current)(input, init)
  }
  const requestInput = typeof Request !== 'undefined' && input instanceof Request ? input : null
  const url =
    typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.href
        : input.url
  const method = init.method ?? requestInput?.method ?? 'GET'
  const headerSource = init.headers ?? requestInput?.headers
  const headers: Record<string, string> = {}
  if (headerSource !== undefined) {
    new Headers(headerSource).forEach((value, name) => {
      headers[name] = value
    })
  }
  let bodyText: string | undefined
  if (init.body !== undefined && init.body !== null) {
    const value: unknown = init.body
    if (typeof value === 'string') bodyText = value
    else if (value instanceof URLSearchParams) bodyText = value.toString()
    else if (value instanceof ArrayBuffer) bodyText = Buffer.from(value).toString('utf8')
    else if (ArrayBuffer.isView(value)) bodyText = Buffer.from(value.buffer, value.byteOffset, value.byteLength).toString('utf8')
    else throw new Error('Unsupported request body for the agent network bridge')
  } else if (requestInput !== null && method !== 'GET' && method !== 'HEAD') {
    bodyText = await requestInput.clone().text()
    if (bodyText === '') bodyText = undefined
  }
  const request: AgentFetchRequest = {
    url,
    method,
    headers,
    ...(bodyText === undefined ? {} : { body: bodyText }),
    ...(init.redirect === undefined ? {} : { redirect: init.redirect === 'manual' ? 'manual' : 'follow' }),
    timeoutMs: 600_000
  }
  const id = nextId++
  return new Promise<Response>((resolve, reject) => {
    const signal = init.signal ?? requestInput?.signal ?? undefined
    if (signal?.aborted === true) {
      reject(new Error('The request was aborted'))
      return
    }
    const entry: Pending = {
      resolve,
      reject,
      chunks: [],
      controller: null,
      response: null,
      closed: false,
      failed: false,
      ...(signal === undefined ? {} : { signal })
    }
    if (signal !== undefined) {
      entry.onAbort = (): void => {
        activePort.postMessage({ type: 'fetchAbort', id })
        const error = new Error('The request was aborted')
        if (entry.controller !== null) {
          entry.controller.error(error)
          cleanup(id, entry)
        } else {
          cleanup(id, entry)
          reject(error)
        }
      }
      signal.addEventListener('abort', entry.onAbort, { once: true })
    }
    pending.set(id, entry)
    activePort.postMessage({ type: 'fetch', id, request })
  })
}

/** Route pi-ai and every other in-process HTTP call through the same Chromium network stack. */
export function installAgentFetch(): void {
  globalThis.fetch = agentFetch as typeof fetch
}

/** True when main stopped reading after its response-byte limit. */
export const wasAgentResponseTruncated = (response: Response): boolean => truncatedResponses.has(response)
