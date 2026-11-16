/**
 * `truncated` used to mean two things at once: "the body was cut short" and "the
 * response was an error". A 404 page came back as `truncated: true`, which reads as a
 * clipping note and says nothing about the page being an error - so a model handed an
 * error page had no way to tell it apart from a short article.
 *
 * These tests pin the split: `status` carries the HTTP result, `truncated` carries only
 * the clipping. The question they answer is the practical one Cindy posed: *can a model
 * that receives a 404 tell that it received a 404?*
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { fetchPage } from '../src/agent/fetch-page.js'

type Reply = { status?: number; headers?: Record<string, string>; body?: string }

/** Replace global fetch for the duration of one test; record what was asked for. */
async function withFetch<T>(replies: Reply[], run: (calls: string[]) => Promise<T>): Promise<T> {
  const original = globalThis.fetch
  const calls: string[] = []
  let index = 0
  globalThis.fetch = (async (input: string | URL | Request) => {
    calls.push(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url)
    const reply = replies[Math.min(index++, replies.length - 1)] ?? {}
    const body = reply.body ?? ''
    return new Response(body, {
      status: reply.status ?? 200,
      headers: reply.headers ?? { 'content-type': 'text/html; charset=utf-8' },
    })
  }) as typeof globalThis.fetch
  try {
    return await run(calls)
  } finally {
    globalThis.fetch = original
  }
}

const html = (title: string, body: string): Reply => ({
  status: 200,
  headers: { 'content-type': 'text/html; charset=utf-8' },
  body: `<html><head><title>${title}</title></head><body>${body}</body></html>`,
})

test('a 404 reports status 404 and does not pretend the body was clipped', async () => {
  await withFetch([{ ...html('Not Found', '<p>there is no such page</p>'), status: 404 }], async () => {
    // 8.8.8.8 is a literal public address, so the SSRF gate passes without any DNS work.
    const result = await fetchPage('http://8.8.8.8/missing')
    assert.equal(result.status, 404, 'the status is the thing a caller branches on')
    assert.equal(result.truncated, false, 'a whole error page was not cut short')
    assert.match(result.text, /there is no such page/, 'the body still comes back')
    assert.equal(result.title, 'Not Found')
  })
})

test('a 503 is also status, not truncation', async () => {
  await withFetch([{ ...html('Down', '<p>maintenance</p>'), status: 503 }], async () => {
    const result = await fetchPage('http://8.8.8.8/')
    assert.equal(result.status, 503)
    assert.equal(result.truncated, false)
  })
})

test('truncated still means what it says when maxChars clips the text', async () => {
  const long = `<p>${'x'.repeat(2000)}</p>`
  await withFetch([html('Long', long)], async () => {
    const whole = await fetchPage('http://8.8.8.8/')
    assert.equal(whole.status, 200)
    assert.equal(whole.truncated, false)

    const clipped = await fetchPage('http://8.8.8.8/', { maxChars: 500 })
    assert.equal(clipped.status, 200, 'clipping does not change the status')
    assert.equal(clipped.truncated, true, 'clipping is what truncated is for')
    assert.match(clipped.text, /truncated at 500 characters/)
  })
})

test('the two signals are independent: a clipped 404 says both', async () => {
  const long = `<p>${'y'.repeat(2000)}</p>`
  await withFetch([{ ...html('Missing', long), status: 404 }], async () => {
    const result = await fetchPage('http://8.8.8.8/', { maxChars: 300 })
    assert.equal(result.status, 404)
    assert.equal(result.truncated, true)
  })
})

test('a binary response carries its status too', async () => {
  await withFetch(
    [{ status: 200, headers: { 'content-type': 'image/png' }, body: '\u0089PNG' }],
    async () => {
      const result = await fetchPage('http://8.8.8.8/logo.png')
      assert.equal(result.status, 200)
      assert.match(result.text, /not shown/)
    },
  )
})

test('a redirect reports the status of the page that was actually read', async () => {
  await withFetch(
    [
      { status: 302, headers: { location: 'http://1.1.1.1/landed' } },
      { ...html('Landed', '<p>you are here</p>'), status: 200 },
    ],
    async (calls) => {
      const result = await fetchPage('http://8.8.8.8/')
      assert.equal(calls.length, 2)
      assert.equal(result.finalUrl, 'http://1.1.1.1/landed')
      assert.equal(result.status, 200, 'not the 302 that pointed there')
      assert.equal(result.truncated, false)
    },
  )
})
