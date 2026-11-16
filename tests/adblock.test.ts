/**
 * @kind detection
 *
 * The ad-blocker's two halves: what a rule means, and what happens to a broken one.
 *
 * Every assertion here is a "this specific shape" answer, because a matcher is the one place where a
 * plausible-looking general test (`assert.ok(shouldBlock(rules, req).blocked)`) passes while the rule
 * language is wrong in three directions at once.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { compileRules, shouldBlock, siteKey } from '../src/main/adblock';
import type { ResourceType } from '../src/main/adblock';

const compile = (text: string) => compileRules(text).rules;

const decide = (rules: string, url: string, type: ResourceType = 'script', firstParty = false) =>
  shouldBlock(compile(rules), { url, resourceType: type, firstParty });

test('a host rule blocks that host and its subdomains, and nothing that merely ends with the name', () => {
  const rules = '||ads.example.com^';

  assert.equal(decide(rules, 'https://ads.example.com/banner.js').blocked, true);
  assert.equal(decide(rules, 'https://cdn.ads.example.com/banner.js').blocked, true, 'a subdomain is the same ad network');

  assert.equal(decide(rules, 'https://example.com/banner.js').blocked, false, 'the bare domain is a different host');
  assert.equal(decide(rules, 'https://notads.example.com/banner.js').blocked, false, 'a suffix is not a subdomain');
  assert.equal(decide(rules, 'https://example.com/ads.example.com/banner.js').blocked, false, 'the path is not the host');
});

test('an exception wins even when a block rule appears after it', () => {
  // The order in the file is the one thing a user cannot see. If "later wins" were true, this list would
  // block, and the same two lines pasted in the other order would not.
  const rules = ['@@||example.com^', '||example.com^'].join('\n');
  const decision = decide(rules, 'https://example.com/ad.js');
  assert.equal(decision.blocked, false);
  assert.match(decision.by ?? '', /^@@/, 'the decision must name the exception, not the block rule it overrode');
});

test('the top-level document is never blocked, whatever the rules say', () => {
  const rules = '||example.com^';
  const document = decide(rules, 'https://example.com/', 'document');
  assert.equal(document.blocked, false, 'blocking a main frame leaves a blank window and no error');
  assert.equal(document.by, null);
  assert.equal(decide(rules, 'https://example.com/frame.html', 'subdocument').blocked, true, 'a subframe is still blockable');
});

test('the app\'s own schemes are out of reach', () => {
  const rules = '||aster^';
  for (const url of ['aster://newtab', 'aster://bookmarks', 'file:///C:/x.html', 'data:text/html,hi', 'about:blank']) {
    assert.equal(decide(rules, url, 'subdocument').blocked, false, url + ' was reachable by a rule');
  }
  assert.equal(siteKey('aster://newtab'), null, 'the app cannot be allowlisted as a site either');
});

test('an unparsable rule is reported with a reason instead of thrown or silently dropped', () => {
  const result = compileRules(['||ads.example.com^', '|broken anchor|', '@@||ok.example^', '||^', 'example.com##.ad'].join('\n'));

  assert.deepEqual(
    result.invalid.map((entry) => entry.source),
    ['|broken anchor|', '||^', 'example.com##.ad'],
  );
  for (const entry of result.invalid) {
    assert.ok(entry.reason.length >= 12, 'a reason shorter than a sentence does not help: ' + entry.reason);
  }
  assert.deepEqual(
    result.rules.map((rule) => rule.source),
    ['||ads.example.com^', '@@||ok.example^'],
    'one bad line must not take the good lines with it',
  );
});

test('resource-type options narrow a rule, and a type nobody understands is not blocked', () => {
  const rules = '||cdn.example.com^$image';
  assert.equal(decide(rules, 'https://cdn.example.com/a.png', 'image').blocked, true);
  assert.equal(decide(rules, 'https://cdn.example.com/a.js', 'script').blocked, false, '$image must not block scripts');

  // `~` inverts an option. This matcher does not implement inversion, so the whole rule is refused rather
  // than half-applied: a rule that blocks the opposite of what it says is worse than a rule that is missing.
  const negated = compileRules('||cdn.example.com^$~image');
  assert.equal(negated.rules.length, 0);
  assert.match(negated.invalid[0].reason, /unsupported/);
});

test('third-party and first-party are opposites and cannot both be set', () => {
  const third = '||tracker.example^$third-party';
  assert.equal(decide(third, 'https://tracker.example/x.js', 'script', false).blocked, true);
  assert.equal(decide(third, 'https://tracker.example/x.js', 'script', true).blocked, false, 'same-site is first party');

  const both = compileRules('||tracker.example^$third-party,first-party');
  assert.equal(both.rules.length, 0);
});

test('a wildcard rule matches the path it names and not a longer path that shares a prefix', () => {
  const rules = '||example.com/ads/*.js';
  assert.equal(decide(rules, 'https://example.com/ads/banner.js').blocked, true);
  assert.equal(decide(rules, 'https://example.com/ads/x/y.js').blocked, true, '* crosses a slash');
  assert.equal(decide(rules, 'https://example.com/ads/banner.png').blocked, false);
  assert.equal(decide(rules, 'https://example.com/adsbanner.js').blocked, false, 'the literal slash still has to be there');
});

test('a plain substring rule is case-insensitive and does not need a scheme', () => {
  const rules = 'banner-';
  assert.equal(decide(rules, 'https://example.com/Banner-1.js').blocked, true);
  assert.equal(decide(rules, 'https://example.com/xbanner-1.js').blocked, true, 'a substring rule does not anchor');
  // The first version of this test asserted the same thing with the pattern '/BANNER-', which does NOT match
  // '/xbanner-1.js' - the leading slash anchored it. The code was right and the assertion was wrong, which
  // is the direction that costs the most: it would have been "fixed" by loosening the matcher.
});

test('the answer names the rule that decided it', () => {
  const decision = decide('||ads.example.com^', 'https://ads.example.com/x.js');
  assert.equal(decision.by, '||ads.example.com^', 'a bug report needs a line, not a behaviour');
});
