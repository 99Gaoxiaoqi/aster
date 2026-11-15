import assert from 'node:assert/strict';
import test from 'node:test';
import { UnsafeUrlError, assertPublicUrl, htmlToText, isBlockedAddress } from '../src/agent/fetch-page';

/**
 * Everything here runs offline. The one thing that is NOT tested on purpose is
 * "a public hostname is allowed": `assertPublicUrl` resolves the host with DNS, so that
 * case depends on the network and on whatever the machine's resolver says. A test that
 * silently passes when the resolver is down is worse than no test, so it is left out
 * and this comment says why. Address literals need no DNS.
 */

test('private and local address literals are blocked', () => {
  const blocked = [
    '127.0.0.1',
    '0.0.0.0',
    '10.1.2.3',
    '100.64.0.1', // CGNAT 100.64/10 - public-looking, not public
    '169.254.169.254', // cloud metadata
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.1',
    '198.18.0.1',
    '::1',
    '::',
    'fe80::1',
    'fd00::1',
    '::ffff:127.0.0.1',
    '::ffff:7f00:1', // the same loopback, spelled as hex groups
  ];
  for (const address of blocked) {
    assert.equal(isBlockedAddress(address), true, `${address} must be blocked`);
  }
});

test('public address literals are not blocked', () => {
  for (const address of ['8.8.8.8', '1.1.1.1', '172.32.0.1', '2606:4700:4700::1111']) {
    assert.equal(isBlockedAddress(address), false, `${address} must be allowed`);
  }
});

test('a string that is not an address at all is blocked, not allowed', () => {
  // The conservative default matters: if a caller ever passes a hostname here by
  // mistake, "unknown" must mean "refuse", not "connect and hope".
  for (const notAnAddress of ['example.com', 'localhost', '', '999.1.1.1']) {
    assert.equal(isBlockedAddress(notAnAddress), true, `${JSON.stringify(notAnAddress)} must be blocked`);
  }
});

test('only http and https are accepted', async () => {
  for (const url of ['ftp://8.8.8.8/', 'file:///etc/passwd']) {
    await assert.rejects(() => assertPublicUrl(url), UnsafeUrlError, `${url} must be refused`);
  }
});

test('URLs with embedded credentials are refused', async () => {
  await assert.rejects(() => assertPublicUrl('http://user:pass@8.8.8.8/'), UnsafeUrlError);
  // Username without a password: proves `url.username` is checked on its own, not
  // only as part of a user:pass pair.
  await assert.rejects(() => assertPublicUrl('https://user@8.8.8.8/'), UnsafeUrlError);
  // NOT a credential case, though it looks like one: here the `@` is in the *path*,
  // and `new URL('http://8.8.8.8/@evil.example/')` reports username "" with
  // pathname "/@evil.example/". Asserting that this is refused made this very test
  // fail once - the `@` character is not the same thing as a credential.
});

test('loopback spelled as a number, hex, or octal is refused after URL normalisation', async () => {
  // Each of these is 127.0.0.1 in disguise. The URL parser is what expands them, so
  // this also pins the assumption that the parser runs before the address check.
  for (const url of ['http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.0.0.1/', 'http://0177.0.0.1/', 'http://[::1]/']) {
    await assert.rejects(() => assertPublicUrl(url), UnsafeUrlError, `${url} must be refused`);
  }
});

test('a public literal is accepted with no DNS lookup', async () => {
  const url = await assertPublicUrl('http://8.8.8.8/');
  assert.equal(url.hostname, '8.8.8.8');
  assert.equal(url.protocol, 'http:');
});

test('a bare host is not a URL, and the error says so', async () => {
  // This is the trap that produces a fake green: `assertPublicUrl('8.8.8.8')` looks
  // like "a public address is allowed", but it throws - for a different reason. Pin it.
  await assert.rejects(
    () => assertPublicUrl('8.8.8.8'),
    (error: unknown) => error instanceof UnsafeUrlError && /not a valid URL/.test(error.message),
  );
});

test('htmlToText keeps the readable text and drops executable content', () => {
  const html = [
    '<html><head><title>T &amp; U</title><style>p{color:red}</style></head>',
    '<body><script>alert(1)</script><p>Hi</p><p>one &lt; two</p>',
    '<ul><li>a</li><li>b</li></ul><!-- hidden --><br/>last</body></html>',
  ].join('');
  const { title, text } = htmlToText(html);
  assert.equal(title, 'T & U');
  assert.match(text, /Hi/);
  assert.match(text, /one < two/, 'entities must be decoded');
  assert.match(text, /- a/);
  assert.match(text, /- b/);
  assert.doesNotMatch(text, /alert\(1\)/, 'script bodies must not leak into the text');
  assert.doesNotMatch(text, /color:red/, 'style bodies must not leak into the text');
  assert.doesNotMatch(text, /hidden/, 'comments must not leak into the text');
  assert.doesNotMatch(text, /<p>|<\/p>/, 'no tags may survive');
});

test('htmlToText on text without a title returns an empty title, not a crash', () => {
  assert.deepEqual(htmlToText('<p>only text</p>'), { title: '', text: 'only text' });
});