/**
 * @kind detection
 *
 * The error page, one layer below the window.
 *
 * The parts that can be wrong here are the classification (a number in, a kind out), the copy (a kind
 * in, a Chinese sentence out) and the string (a url in, an escaped page out). What this cannot see is
 * whether `did-fail-load` fires - that needs a real failed navigation, and the handoff records that it
 * is the layer still unverified.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { ERROR_CSS, classifyLoadError, errorCopy, errorKindLabel, renderErrorPage } from '../src/main/error-page.js'

const escape = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char)

test('Chromium error codes map to the six causes and an honest fallback', () => {
  assert.equal(classifyLoadError(-105), 'dns', 'ERR_NAME_NOT_RESOLVED');
  assert.equal(classifyLoadError(-137), 'dns', 'ERR_NAME_RESOLUTION_FAILED');
  assert.equal(classifyLoadError(-106), 'offline', 'ERR_INTERNET_DISCONNECTED');
  assert.equal(classifyLoadError(-21), 'offline', 'ERR_NETWORK_CHANGED');
  assert.equal(classifyLoadError(-102), 'refused', 'ERR_CONNECTION_REFUSED');
  assert.equal(classifyLoadError(-109), 'refused', 'ERR_ADDRESS_UNREACHABLE');
  assert.equal(classifyLoadError(-7), 'timeout', 'ERR_TIMED_OUT');
  assert.equal(classifyLoadError(-118), 'timeout', 'ERR_CONNECTION_TIMED_OUT');
  // The whole certificate range, so a code this build has never seen still gets the warning.
  assert.equal(classifyLoadError(-200), 'certificate');
  assert.equal(classifyLoadError(-207), 'certificate');
  assert.equal(classifyLoadError(-250), 'certificate', 'an unfamiliar code inside the range');
  assert.equal(classifyLoadError(-107), 'certificate', 'ERR_SSL_PROTOCOL_ERROR');
  assert.equal(classifyLoadError(-20), 'blocked', 'ERR_BLOCKED_BY_CLIENT');
  assert.equal(classifyLoadError(-312), 'blocked', 'ERR_DISALLOWED_URL_SCHEME');
  assert.equal(classifyLoadError(-2), 'other', 'ERR_FAILED');
  assert.equal(classifyLoadError(0), 'other');
});

test('every kind has its own human sentence, in Chinese', () => {
  const kinds = ['dns', 'offline', 'refused', 'timeout', 'certificate', 'blocked', 'other'] as const;
  const titles = new Set<string>();
  for (const kind of kinds) {
    const copy = errorCopy(kind);
    assert.match(copy.title, /[\u4e00-\u9fff]/, `${kind}: the title is not Chinese`);
    assert.ok(copy.body.trim().length > 10, `${kind}: the body says nothing`);
    titles.add(copy.title);
    // The classification is an internal name; the line above the title must be words a person can use,
    // not the enum ("dns", "offline"), which reads like a debugging build.
    assert.match(errorKindLabel(kind), /[\u4e00-\u9fff]/, `${kind}: the kind label is not Chinese`);
  }
  assert.equal(titles.size, kinds.length, 'two kinds share a title, so the classification is invisible');
  assert.match(errorCopy('dns').body, /\{host\}/, 'the dns copy lost the placeholder the host fills');
  assert.notEqual(errorKindLabel('dns'), 'dns');
});

test('the page names the host, echoes the address, and offers a retry', () => {
  const html = renderErrorPage({
    url: 'https://missing.example/path?q=1',
    code: -105,
    description: 'ERR_NAME_NOT_RESOLVED',
    escape,
    style: ERROR_CSS
  });
  assert.ok(html.includes('找不到这个网站'));
  assert.ok(html.includes('missing.example'), 'the host is not in the sentence');
  assert.ok(!html.includes('{host}'), 'the placeholder was printed to the user');
  assert.ok(html.includes('https://missing.example/path?q=1'), 'the address is not echoed');
  assert.ok(html.includes('href="https://missing.example/path?q=1"'), 'the retry link does not point at the address');
  assert.ok(html.includes('错误代码 -105'), 'the code is missing');
  assert.ok(html.includes('ERR_NAME_NOT_RESOLVED'), 'the engine description is missing');
});

test('the url is escaped everywhere it lands, because a failed url is still untrusted input', () => {
  const html = renderErrorPage({
    url: 'https://example.com/"><script>alert(1)</script>',
    code: -2,
    description: '',
    escape,
    style: ''
  });
  assert.ok(!html.includes('<script>alert(1)</script>'), 'the url was rendered as markup');
  assert.ok(html.includes('&lt;script&gt;'), 'the escaped url is not present at all');
});

test('a non-http address gets no retry button, because it would fail the same way twice', () => {
  const html = renderErrorPage({ url: 'not a url', code: -2, description: '', escape, style: '' });
  assert.ok(!html.includes('>重试<'), 'a retry link was offered for an address that cannot load');
  assert.ok(html.includes('打开新标签页'), 'the way out is missing');
});

test('the page rules use only variables the shared token block defines', () => {
  const literals = ERROR_CSS.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
  assert.deepEqual(literals, [], 'ERROR_CSS contains colour literals');

  const used = new Set([...ERROR_CSS.matchAll(/var\((--[a-z-]+)/g)].map((match) => match[1]));
  const known: Record<string, true> = {
    '--ink': true,
    '--ink-muted': true,
    '--ink-faint': true,
    '--border': true,
    '--surface': true,
    '--danger': true,
    '--danger-text': true,
    '--danger-surface': true,
    '--accent': true,
    '--radius-md': true,
    '--font-scale': true
  };
  const unknown = [...used].filter((name) => known[name] !== true);
  assert.deepEqual(unknown, [], 'these variables are not in PAGE_TOKENS: ' + unknown.join(', '));
});
