/**
 * @kind regression
 *
 * A text-only model and a screenshot. The Direct runner used to hard-code image support, so a
 * `screenshot_tab` capture became an `image_url` part and a relay answered 400 "Invalid base64
 * image_url" - the conversation stopped on the one tool whose whole purpose is to be looked at.
 *
 * Three behaviours are pinned here: the mapping honours the provider switch, a rejected payload is
 * retried once without images, and a history that never carried one is not retried at all (a second
 * identical request would only cost the same 400 twice).
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { createDirectEngine, withoutUnsupportedImages } from '../src/agent/engines/direct'
import type { EngineTurnRequest } from '../src/agent/engine'
import type { StoredWireMessage } from '../src/agent/chat-store'
import type { ProviderConfig } from '../src/shared/types'
import { OMITTED_IMAGE_NOTICE } from '../src/shared/engines'

const provider = (overrides: Partial<ProviderConfig> = {}): ProviderConfig => ({
  baseUrl: 'https://relay.example/v1',
  apiKey: 'key',
  model: 'deepseek-v4.1-flash',
  protocol: 'openai-chat',
  supportsImages: false,
  ...overrides
})

const history = (): StoredWireMessage[] => [
  { role: 'user', content: 'look at this', images: [{ mediaType: 'image/png', data: 'AAAA' }] }
]

const request = (wire: readonly StoredWireMessage[]): EngineTurnRequest => ({
  history: wire,
  systemPrompt: 'system',
  tools: [],
  model: 'deepseek-v4.1-flash',
  conversationId: 'chat-1',
  effort: null,
  budgetTokens: 60_000,
  signal: new AbortController().signal,
  onText: () => undefined
})

const streamOk = (): Response => new Response('data: [DONE]\n\n', { status: 200 })

const bodyOf = (init: RequestInit | undefined): {
  messages: Array<{ role: string; content: unknown }>
} => JSON.parse(String(init?.body)) as { messages: Array<{ role: string; content: unknown }> }

const hasImagePart = (body: { messages: Array<{ role: string; content: unknown }> }): boolean =>
  JSON.stringify(body).includes('image_url')

const withFetch = async (
  stub: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
  work: () => Promise<void>
): Promise<void> => {
  const original = globalThis.fetch
  globalThis.fetch = stub as typeof globalThis.fetch
  try {
    await work()
  } finally {
    globalThis.fetch = original
  }
}

test('the mapping removes image parts and tells the model they were omitted', () => {
  const mapped = withoutUnsupportedImages(history(), false)
  const user = mapped[0]
  assert.equal(user?.role, 'user')
  assert.equal('images' in (user ?? {}), false)
  assert.match(user?.content ?? '', /look at this/)
  assert.match(user?.content ?? '', new RegExp(OMITTED_IMAGE_NOTICE.replace(/[\[\]]/g, '\\$&')))

  const untouched = history()
  assert.equal(withoutUnsupportedImages(untouched, true), untouched, 'a supported image is not copied or changed')
})

test('a text-only provider sends no image part', async () => {
  let body: { messages: Array<{ role: string; content: unknown }> } = { messages: [] }
  await withFetch(
    async (_input, init) => {
      body = bodyOf(init)
      return streamOk()
    },
    async () => {
      await createDirectEngine(provider({ supportsImages: false })).completeTurn(request(history()))
    }
  )
  assert.equal(hasImagePart(body), false)
  assert.match(String(body.messages[1]?.content ?? ''), /图片已省略/, 'the text says what was left out')
})

test('an image-capable provider still sends the image part', async () => {
  let body: { messages: Array<{ role: string; content: unknown }> } = { messages: [] }
  await withFetch(
    async (_input, init) => {
      body = bodyOf(init)
      return streamOk()
    },
    async () => {
      await createDirectEngine(provider({ supportsImages: true })).completeTurn(request(history()))
    }
  )
  assert.equal(hasImagePart(body), true)
  assert.match(JSON.stringify(body), /data:image\/png;base64,AAAA/)
})

test('a text-only provider sends no image part on the Anthropic wire either', async () => {
  let sent: { messages: Array<{ content: unknown }> } | null = null
  await withFetch(
    async (_input, init) => {
      sent = JSON.parse(String(init?.body)) as { messages: Array<{ content: unknown }> }
      return new Response(
        'data: {"type":"message_stop"}\n\n',
        { status: 200 }
      )
    },
    async () => {
      await createDirectEngine(provider({ supportsImages: false, protocol: 'anthropic-messages' })).completeTurn(
        request(history())
      )
    }
  )
  assert.equal(JSON.stringify(sent).includes('"type":"image"'), false)
})

test('a 400 about base64 image_url retries once, with every image removed', async () => {
  const bodies: Array<{ messages: Array<{ role: string; content: unknown }> }> = []
  await withFetch(
    async (_input, init) => {
      bodies.push(bodyOf(init))
      if (bodies.length === 1) {
        return new Response('{"error":{"message":"Invalid base64 image_url"}}', { status: 400 })
      }
      return streamOk()
    },
    async () => {
      await createDirectEngine(provider({ supportsImages: true })).completeTurn(request(history()))
    }
  )

  assert.equal(bodies.length, 2, 'the rejected request is tried once more')
  assert.equal(hasImagePart(bodies[0] ?? { messages: [] }), true, 'the first attempt trusts the setting')
  assert.equal(hasImagePart(bodies[1] ?? { messages: [] }), false, 'the retry carries no image at all')
  assert.match(String(bodies[1]?.messages[1]?.content ?? ''), /图片已省略/)
})

test('the same 400 with no image in history is not retried', async () => {
  let calls = 0
  await withFetch(
    async () => {
      calls += 1
      return new Response('{"error":{"message":"Invalid base64 image_url"}}', { status: 400 })
    },
    async () => {
      await assert.rejects(
        createDirectEngine(provider({ supportsImages: true })).completeTurn(
          request([{ role: 'user', content: 'no picture here' }])
        ),
        /Invalid base64 image_url/
      )
    }
  )
  assert.equal(calls, 1, 'a retry with nothing to remove would send the same failing request again')
})
