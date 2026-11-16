import assert from 'node:assert/strict';
import test from 'node:test';
import { UnsafeUrlError, fetchPage } from '../src/agent/fetch-page';

/**
 * Shape and redirect coverage for `fetchPage()`, with `fetch` replaced by a stub.
 *
 * Nothing here touches the network: the address literals below (8.8.8.8, 1.1.1.1,
 * 127.0.0.1) are recognised by `isIP`, so `assertPublicUrl` never needs a DNS lookup.
 * That is what makes these tests runnable offline - the earlier fetch-page tests only
 * covered the pure predicates, and the return shape and the redirect loop had never been
 * exercised at all.
 *
 * The stub is installed per test and always removed again, so a failure in one test
 * cannot leak a fake `fetch` into another.
 */

type StubReply = { status?: number; headers?: Record<string, string>; body?: string; delayMs?: number };

const withFetch = async (replies: StubReply[], run: (calls: string[]) => Promise<void>): Promise<void> => {
  const original = globalThis.fetch;
  const calls: string[] = [];
  let index = 0;
  globalThis.fetch = (async (input: string | URL | Request) => {
    calls.push(String(input instanceof Request ? input.url : input));
    const reply = replies[Math.min(index, replies.length - 1)] ?? {};
    index += 1;
    if (reply.delayMs) await new Promise((resolve) => setTimeout(resolve, reply.delayMs));
    return new Response(reply.body ?? '', {
      status: reply.status ?? 200,
      headers: reply.headers ?? {},
    });
  }) as typeof globalThis.fetch;
  try {
    await run(calls);
  } finally {
    globalThis.fetch = original;
  }
};

const html = (title: string, body: string): StubReply => ({
  status: 200,
  headers: { 'content-type': 'text/html; charset=utf-8' },
  body: `<html><head><title>${title}</title></head><body>${body}</body></html>`,
});

test('the returned object has exactly the six documented fields, with the right types', async () => {
  await withFetch([html('Example Domain', '<p>Hello there</p>')], async () => {
    const result = await fetchPage('http://8.8.8.8/');
    assert.deepEqual(
      Object.keys(result).sort(),
      ['contentType', 'finalUrl', 'status', 'text', 'title', 'truncated'],
      'the shape is the contract: a field added or removed here changes every caller',
    );
    assert.equal(typeof result.title, 'string');
    assert.equal(typeof result.finalUrl, 'string');
    assert.equal(typeof result.contentType, 'string');
    assert.equal(typeof result.text, 'string');
    assert.equal(typeof result.truncated, 'boolean', 'truncated must always be a boolean, never undefined');
    assert.equal(typeof result.status, 'number', 'status must be a number, never a string or undefined');
    assert.equal(result.status, 200, 'status is the status of the page that was actually read');
    assert.equal(result.title, 'Example Domain');
    assert.equal(result.finalUrl, 'http://8.8.8.8/');
    assert.equal(result.contentType, 'text/html; charset=utf-8');
    assert.match(result.text, /Hello there/);
    assert.equal(result.truncated, false);
  });
});

test('truncated is false for a short page and true when maxChars clips it', async () => {
  const long = `<p>${'x'.repeat(2000)}</p>`;
  await withFetch([html('Long', long)], async () => {
    const whole = await fetchPage('http://8.8.8.8/');
    assert.equal(whole.truncated, false, 'a short body must not be flagged');

    const clipped = await fetchPage('http://8.8.8.8/', { maxChars: 500 });
    assert.equal(clipped.truncated, true, 'a clipped body must be flagged');
    assert.ok(clipped.text.length < whole.text.length, 'the clipped text must actually be shorter');
    assert.match(clipped.text, /truncated at 500 characters/);
  });
});

test('a redirect is followed and finalUrl is the destination, not the starting point', async () => {
  await withFetch(
    [
      { status: 302, headers: { location: 'http://1.1.1.1/landed' } },
      html('Landed', '<p>you are here</p>'),
    ],
    async (calls) => {
      const result = await fetchPage('http://8.8.8.8/');
      assert.equal(calls.length, 2, 'the stub must have been asked twice');
      assert.equal(result.finalUrl, 'http://1.1.1.1/landed');
      assert.equal(result.title, 'Landed');
      assert.match(result.text, /you are here/);
    },
  );
});

test('a redirect pointing at a private address is refused, not followed', async () => {
  // The whole reason each hop is re-validated: a public page must not be able to walk the
  // fetcher onto the loopback interface.
  await withFetch([{ status: 302, headers: { location: 'http://127.0.0.1/admin' } }], async (calls) => {
    await assert.rejects(() => fetchPage('http://8.8.8.8/'), UnsafeUrlError);
    assert.equal(calls.length, 1, 'it must stop at the redirecting response and never request the private URL');
  });
});

test('a redirect loop gives up instead of following forever', async () => {
  await withFetch([{ status: 302, headers: { location: 'http://1.1.1.1/again' } }], async (calls) => {
    await assert.rejects(() => fetchPage('http://8.8.8.8/'), /More than 10 redirects/);
    assert.equal(calls.length, 11, 'ten hops allowed plus the one that overflows');
  });
});

test('a non-text response is reported, not decoded as garbage', async () => {
  await withFetch(
    [{ status: 200, headers: { 'content-type': 'image/png' }, body: '\u0089PNG' }],
    async () => {
      const result = await fetchPage('http://8.8.8.8/');
      assert.equal(result.title, '');
      assert.equal(result.contentType, 'image/png');
      assert.match(result.text, /image\/png content, \d+ bytes, not shown/);
    },
  );
});

test('a whole error page is returned intact: status carries the failure, not truncated', async () => {
  // The overload this pair used to pin is gone. `status` now carries "the server failed"
  // and `truncated` means only "the body was cut short", so a complete 503 page is
  // truncated: false - it was not cut, it was just an error.
  await withFetch(
    [{ status: 503, headers: { 'content-type': 'text/html' }, body: '<html><body>busy</body></html>' }],
    async () => {
      const result = await fetchPage('http://8.8.8.8/');
      assert.equal(result.status, 503, 'status must report the status of the page that was read');
      assert.equal(result.truncated, false, 'a whole error page was not cut short');
      assert.match(result.text, /busy/, 'the body is still returned: the caller decides what to do with it');
    },
  );
});

test('the same body reads as an error page at 404 and as content at 200', async () => {
  // The question the `status` field has to answer: given only the result, can a caller tell
  // "this is an error page" from "this is the page"? Both halves are needed - a check that
  // only asserts the 404 case would also pass if every result looked like an error.
  const body = '<html><head><title>Oops</title></head><body><p>not here</p></body></html>';
  await withFetch([{ status: 404, headers: { 'content-type': 'text/html' }, body }], async () => {
    const error = await fetchPage('http://8.8.8.8/');
    assert.equal(error.status, 404);
    assert.equal(error.truncated, false, 'the 404 page was short, so nothing was cut');
    assert.ok(error.status >= 400, 'a caller can spot the failure without parsing the text');
  });
  await withFetch([{ status: 200, headers: { 'content-type': 'text/html' }, body }], async () => {
    const ok = await fetchPage('http://8.8.8.8/');
    assert.equal(ok.status, 200);
    assert.ok(ok.status < 400, 'the same body at 200 must read as content, not as an error');
  });
});