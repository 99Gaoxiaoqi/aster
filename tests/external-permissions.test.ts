/**
 * @kind detection
 *
 * The rules an outside client lives under, checked as decisions rather than described in prose.
 *
 * The spike (`scripts/external-agent-spike.mjs`) proved that an MCP handshake and tool calls work over
 * stdio. Every test here is about the question that follows it: given a session, a tool and a URL, is this
 * call allowed - and when it is not, **does the caller find out**.
 *
 * Two things are checked in every refusal, and the second is the one this codebase keeps getting wrong:
 *
 *   1. the verdict       `allowed: false` with the right code
 *   2. the sentence      naming the tool, the origin, and what would lift it
 *
 * A refusal that returns an empty result is indistinguishable from a success that did nothing, which is the
 * failure shape found five times in one night. So a denial is a value with a reason, never a quiet no.
 *
 * The origin tests are deliberately written as attacks rather than as happy paths: a suffix
 * (`example.com.evil.tld`), a downgrade (`http://` for a `https://` grant), a different port, a bare host
 * under a wildcard. A grant matcher that is a prefix or a substring passes every happy path and fails all
 * four of those, which is why the happy path is the one test and the attacks are the rest.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import {
  decide,
  describeSession,
  endSession,
  grantCovers,
  grantOrigin,
  normalizeOrigin,
  openSession,
  type CallRequest,
  type ExternalSession,
  type TabRef,
} from '../src/agent/external-permissions';

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';

const TABS: TabRef[] = [
  // Two tabs are active here on purpose: the user's own active tab, and the tab the outside client opened
  // for itself. They are active in different groups, which is what `active` means.
  { id: '1', owner: 'user', url: 'https://mail.example.com/inbox', active: true },
  { id: '2', owner: 'agent', url: 'https://example.com/docs' },
  { id: '3', owner: 'external', url: 'https://example.com/', active: true },
];

/** A session with one write grant, which is what a person clicking "allow" produces. */
const granted = (origin = 'https://example.com'): ExternalSession => {
  const opened = openSession('s1');
  return grantOrigin(opened, 'write', origin).session;
};

const wants = (session: ExternalSession, request: CallRequest) => decide(session, request, TABS);

/* ------------------------------------------------------------------ the default */

test('a session starts with no grants and says so in one line', () => {
  const session = openSession('s1');
  assert.deepEqual(session.grants, []);
  assert.equal(session.ended, false);
  assert.match(describeSession(session), /read-only, no explicit grants/);
});

test('listing tabs needs no grant: knowing what is open is not acting on it', () => {
  const decision = wants(openSession('s1'), { tool: 'list_tabs' });
  assert.equal(decision.allowed, true);
});

test("reading the client's own tab needs no grant", () => {
  const decision = wants(openSession('s1'), { tool: 'read_tab', tabId: '3' });
  assert.equal(decision.allowed, true);
  assert.equal(decision.allowed && decision.tier, 'read');
});

test("reading the user's tab is refused until it is granted, and the refusal is specific", () => {
  const decision = wants(openSession('s1'), { tool: 'read_tab', tabId: '1' });
  assert.equal(decision.allowed, false);
  assert.equal(decision.allowed === false && decision.code, 'user-tab-not-granted');
  if (decision.allowed) return;
  assert.match(decision.reason, /read_tab/);
  assert.match(decision.reason, /https:\/\/mail\.example\.com/);
  // A signed-in tab is the user's session, so the sentence has to say why, not just "denied".
  assert.match(decision.reason, /signed-in|user/);
  assert.deepEqual(decision.grant, { tier: 'read', origin: 'https://mail.example.com' });
});

/* ------------------------------------------------------------------ write is refused by default */

test('a write is refused with no grant, and the refusal names the grant that would lift it', () => {
  const decision = wants(openSession('s1'), { tool: 'navigate_tab', url: 'https://example.com/' });
  assert.equal(decision.allowed, false);
  assert.equal(decision.allowed === false && decision.code, 'origin-not-granted');
  if (decision.allowed) return;
  assert.match(decision.reason, /navigate_tab/);
  assert.match(decision.reason, /https:\/\/example\.com/);
  assert.deepEqual(decision.grant, { tier: 'write', origin: 'https://example.com' });
  // The client cannot widen its own permissions - that is the model, not an implementation detail.
  assert.match(decision.reason, /cannot grant it to itself/);
});

test('after a person grants the origin, the same call is allowed', () => {
  const decision = wants(granted(), { tool: 'navigate_tab', url: 'https://example.com/login' });
  assert.equal(decision.allowed, true);
  assert.equal(decision.allowed && decision.origin, 'https://example.com');
});

/* ------------------------------------------------------------------ what a grant does NOT cover */

test('a prefix lookalike is not covered', () => {
  const decision = wants(granted(), { tool: 'navigate_tab', url: 'https://example.com.evil.tld/' });
  assert.equal(decision.allowed, false);
  assert.equal(decision.allowed === false && decision.code, 'origin-not-granted');
});

test('a scheme downgrade is not covered', () => {
  const decision = wants(granted(), { tool: 'navigate_tab', url: 'http://example.com/' });
  assert.equal(decision.allowed, false);
});

test('a different port is not covered', () => {
  const decision = wants(granted(), { tool: 'navigate_tab', url: 'https://example.com:8443/' });
  assert.equal(decision.allowed, false);
});

test('the same origin with a path, a capital, or the default port is covered', () => {
  for (const url of ['https://example.com/a/b?q=1#f', 'https://EXAMPLE.com/', 'https://example.com:443/x']) {
    const decision = wants(granted(), { tool: 'navigate_tab', url });
    assert.equal(decision.allowed, true, url);
  }
});

test('a wildcard covers one more label and nothing else', () => {
  const wildcard = { tier: 'write' as const, origin: 'https://*.example.com' };
  assert.equal(grantCovers(wildcard, 'https://a.example.com'), true);
  assert.equal(grantCovers(wildcard, 'https://a.b.example.com'), true);
  // The bare host is a different origin from its subdomains, and `example.com.evil.tld` is not a subdomain.
  assert.equal(grantCovers(wildcard, 'https://example.com'), false);
  assert.equal(grantCovers(wildcard, 'https://example.com.evil.tld'), false);
  assert.equal(grantCovers(wildcard, 'http://a.example.com'), false);
  assert.equal(grantCovers(wildcard, 'https://a.example.com:8443'), false);
});

/* ------------------------------------------------------------------ schemes that reach past the web */

test('file, app-internal and script URLs are refused by name', () => {
  for (const [url, scheme] of [
    ['file:///C:/Windows/win.ini', 'file'],
    ['aster://settings', 'aster'],
    ['javascript:alert(1)', 'javascript'],
    ['data:text/html,hi', 'data'],
  ]) {
    const decision = wants(granted(), { tool: 'navigate_tab', url });
    assert.equal(decision.allowed, false, url);
    assert.equal(decision.allowed === false && decision.code, 'scheme-not-allowed', url);
    assert.ok(decision.allowed === false && decision.reason.includes(scheme), url + ' should name ' + scheme);
  }
});

test('a non-web origin cannot be granted in the first place', () => {
  const attempt = grantOrigin(openSession('s1'), 'write', 'file:///C:/');
  assert.equal(attempt.accepted, false);
  assert.deepEqual(attempt.session.grants, []);
  assert.match(attempt.reason, /http and https/);
});

test('normalizeOrigin has no answer for a non-web URL, which is how the caller is stopped', () => {
  assert.equal(normalizeOrigin('aster://newtab'), null);
  assert.equal(normalizeOrigin('not a url'), null);
  assert.equal(normalizeOrigin('https://example.com'), 'https://example.com');
});

/* ------------------------------------------------------------------ ownership is not grantable */

test("no grant lets an outside client act on the user's own tab", () => {
  const session = granted('https://mail.example.com');
  const decision = wants(session, { tool: 'click', tabId: '1', url: 'https://mail.example.com/' });
  assert.equal(decision.allowed, false);
  assert.equal(decision.allowed === false && decision.code, 'not-your-tab');
  if (decision.allowed) return;
  // And nothing is offered as a fix, because there is nothing the caller can do.
  assert.equal(decision.grant, null);
  assert.match(decision.reason, /handing the tab over/);
});

test("a write grant is checked against the tab's origin for tools that carry no URL", () => {
  // The session holds https://example.com; the tab is on https://example.com/docs, same origin.
  assert.equal(wants(granted(), { tool: 'click', tabId: '2' }).allowed, true);
  // A tab on a different origin is not covered by that grant.
  const other: TabRef[] = [{ id: '9', owner: 'external', url: 'https://other.test/x' }];
  const decision = decide(granted(), { tool: 'click', tabId: '9' }, other);
  assert.equal(decision.allowed, false);
});

test('a typo in a tab id is refused rather than silently becoming the active tab', () => {
  const decision = wants(openSession('s1'), { tool: 'read_tab', tabId: '99' });
  assert.equal(decision.allowed, false);
  assert.equal(decision.allowed === false && decision.code, 'unknown-tab');
});

test('an unclassified tool is refused: the default is closed', () => {
  const decision = wants(openSession('s1'), { tool: 'download_file', url: 'https://example.com/x' });
  assert.equal(decision.allowed, false);
  assert.equal(decision.allowed === false && decision.code, 'unknown-tool');
  if (decision.allowed) return;
  assert.match(decision.reason, /TIERS/);
});

/* ------------------------------------------------------------------ the session is the boundary */

test('ending the session drops the grants, and the ended object stays refused', () => {
  const session = granted();
  const ended = endSession(session);
  assert.deepEqual(ended.grants, []);
  assert.match(describeSession(ended), /ended, no grants/);

  const decision = decide(ended, { tool: 'navigate_tab', url: 'https://example.com/' }, TABS);
  assert.equal(decision.allowed, false);
  assert.equal(decision.allowed === false && decision.code, 'session-ended');
});

test('a grant cannot be added to an ended session', () => {
  const attempt = grantOrigin(endSession(openSession('s1')), 'write', 'https://example.com');
  assert.equal(attempt.accepted, false);
  assert.deepEqual(attempt.session.grants, []);
});

test('this module has no way to write a grant down', () => {
  // ④ says a grant dies with the session. That is only true if nothing here can serialize one, so the
  // check is on the module's own exports rather than on a comment promising restraint.
  const source = readFileSync(path.join(REPO_ROOT, 'src/agent/external-permissions.ts'), 'utf8');
  const exported = [...source.matchAll(/export\s+(?:const|function|interface|type)\s+(\w+)/g)].map((match) => match[1]);
  assert.ok(exported.length > 5, 'the export scan found ' + exported.length + ' exports; if it broke it would pass for the wrong reason');
  const writes = exported.filter((name) => /persist|save|serial|store|write|load/i.test(name));
  assert.deepEqual(writes, [], 'these exports could outlive a session: ' + writes.join(', '));
  assert.doesNotMatch(source, /writeFileSync|createWriteStream|localStorage/);
});

/* ------------------------------------------------------------------ every refusal is audible */

test('every refusal is a sentence naming the tool, and an allow never carries a denial code', () => {
  const cases: CallRequest[] = [
    { tool: 'navigate_tab', url: 'https://example.com/' },
    { tool: 'navigate_tab', url: 'file:///C:/Windows/win.ini' },
    { tool: 'read_tab', tabId: '1' },
    { tool: 'read_tab', tabId: '99' },
    { tool: 'nope' },
    { tool: 'click', tabId: '1' },
  ];

  for (const request of cases) {
    const decision = wants(openSession('s1'), request);
    assert.equal(decision.allowed, false, request.tool);
    if (decision.allowed) continue;
    assert.ok(decision.reason.length > 40, 'the refusal for ' + request.tool + ' is too short to act on: ' + decision.reason);
    assert.ok(decision.reason.includes(request.tool), 'the refusal should name the tool: ' + decision.reason);
    assert.doesNotMatch(decision.reason, /\bok\b|success/i);
  }
});
