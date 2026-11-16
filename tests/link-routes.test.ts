import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  changesNothing,
  compileRoutes,
  resolveRoute,
  type RouteRule,
} from '../src/main/link-routes.js';

const KNOWN = 'https://example.com/x';

test('with no rules, every url leaves unchanged - the unconfigured browser does nothing new', () => {
  const routes = compileRoutes([]);
  assert.deepEqual(routes.rules, []);
  assert.deepEqual(routes.invalid, []);

  for (const url of [KNOWN, 'https://other.test/a?b=1', 'http://plain.test/']) {
    const decision = resolveRoute(url, routes);
    assert.equal(decision.action, 'leave');
    assert.equal(decision.url, url, 'a url must come back byte-for-byte, not normalised');
    assert.equal(changesNothing(decision), true);
  }
});

test('one rule sends one known url to the system browser', () => {
  const routes = compileRoutes([{ pattern: '^https://example\\.com/x$', kind: 'external' }]);
  const decision = resolveRoute(KNOWN, routes);
  assert.deepEqual(decision, { action: 'external', url: KNOWN, pattern: '^https://example\\.com/x$' });
  assert.equal(changesNothing(decision), false);
});

test('a rule that does not match leaves the url alone', () => {
  const routes = compileRoutes([{ pattern: '^https://example\\.com/y$', kind: 'external' }]);
  assert.deepEqual(resolveRoute(KNOWN, routes), { action: 'leave', url: KNOWN });
});

test('a rewrite swaps the host and keeps what the capture group kept', () => {
  const routes = compileRoutes([
    { pattern: '^https://old\\.test/(.*)$', kind: 'rewrite', target: 'https://new.test/$1' },
  ]);
  const decision = resolveRoute('https://old.test/path?q=1', routes);
  assert.deepEqual(decision, {
    action: 'rewrite',
    url: 'https://new.test/path?q=1',
    pattern: '^https://old\\.test/(.*)$',
  });
});

test('the first matching rule wins, because the order is the only thing a person can predict', () => {
  const routes = compileRoutes([
    { pattern: 'example\\.com', kind: 'external' },
    { pattern: 'example\\.com/x', kind: 'rewrite', target: 'https://new.test/' },
  ]);
  assert.equal(resolveRoute(KNOWN, routes).action, 'external', 'the list order decides, not specificity');
});

test('a rewritten url is not matched again, so two rules pointing at each other cannot spin', () => {
  const routes = compileRoutes([
    { pattern: '^https://a\\.test/', kind: 'rewrite', target: 'https://b.test/' },
    { pattern: '^https://b\\.test/', kind: 'rewrite', target: 'https://a.test/' },
  ]);
  const decision = resolveRoute('https://a.test/one', routes);
  assert.equal(decision.action, 'rewrite');
  assert.equal(decision.action === 'rewrite' ? decision.url : '', 'https://b.test/one');
});

test('a url the app owns is never routed, whatever the rules say', () => {
  const rules: RouteRule[] = [{ pattern: 'aster://', kind: 'external' }];
  const routes = compileRoutes(rules);
  for (const url of ['aster://newtab/', 'aster://history/?q=1', 'about:blank', 'file:///tmp/x']) {
    assert.deepEqual(resolveRoute(url, routes), { action: 'leave', url }, `${url} must be left alone`);
  }
});

test('an unusable pattern is reported with its reason instead of being silently dropped', () => {
  const routes = compileRoutes([
    { pattern: '([', kind: 'external' },
    { pattern: '   ', kind: 'external' },
    { pattern: '^https://ok\\.test', kind: 'rewrite', target: '' },
    { pattern: '^https://ok\\.test', kind: 'rewrite', target: 'javascript:alert(1)' },
  ]);
  assert.equal(routes.rules.length, 0, 'none of these can do anything');
  assert.equal(routes.invalid.length, 4, 'every one of them has to be reported');
  assert.match(routes.invalid[0].reason, /not a usable regular expression/);
  assert.match(routes.invalid[1].reason, /empty/);
  assert.match(routes.invalid[2].reason, /needs a target/);
  assert.match(routes.invalid[3].reason, /http\(s\) url/);
});

test('a rewrite that would land outside http(s) leaves the original url alone', () => {
  const routes = compileRoutes([
    { pattern: '^https://example\\.com/x$', kind: 'rewrite', target: 'aster://history/' },
  ]);
  assert.equal(routes.invalid.length, 1, 'the target is rejected when the rule is compiled');
  assert.deepEqual(resolveRoute(KNOWN, routes), { action: 'leave', url: KNOWN });
});

test('a pattern long enough to backtrack badly is refused instead of being run on every navigation', () => {
  const long = 'a'.repeat(501);
  const routes = compileRoutes([{ pattern: long, kind: 'external' }]);
  assert.equal(routes.rules.length, 0);
  assert.equal(routes.invalid.length, 1);
  assert.match(routes.invalid[0].reason, /longer than 500/);
});
