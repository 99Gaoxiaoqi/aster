/**
 * @kind detection
 *
 * The store in front of the ad-blocker's rules file: the one file in this app meant to be edited by hand,
 * which makes it the one most likely to arrive broken.
 *
 * The assertions read as sentences about a file on disk - "a half-written file costs the user their last
 * edit, not their browser" - because that is the actual contract. A store that throws on bad JSON takes
 * the window down with it at startup.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

/**
 * Every scratch directory this file creates, so the run can remove them.
 *
 * A test that leaves directories behind in %TEMP% is a test that slowly fills the machine it runs on. The
 * defect next door is worse - a test that leaves a WORLD-WRITABLE directory behind - but the class is the
 * same one: the test creates something and nobody owns cleaning it up.
 */
const createdDirs: string[] = [];
const scratchDir = (prefix: string): string => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
};

import { after } from 'node:test';

after(() => {
  for (const dir of createdDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // A directory that will not delete must not turn a green run red; it is litter, not a result.
    }
  }
});

import { AdblockStore, sanitizeAdblockState } from '../src/main/adblock-store';

const fresh = (): string => path.join(scratchDir('aster-adblock-'), 'adblock.json');

test('the default is off, and that is a decision rather than caution', () => {
  const store = new AdblockStore(fresh());
  assert.deepEqual(store.get(), { enabled: false, rules: [], allowlist: [] });
  // Defaulting to on would change what every page silently drops, which is a product decision. The store
  // must not make it, so this assertion is the record of that: if somebody flips the default, this test is
  // where they have to say so.
});

test('a file that cannot be parsed leaves an empty state instead of throwing', () => {
  const file = fresh();
  writeFileSync(file, '{"enabled": true, "rules": [', 'utf8');
  const store = new AdblockStore(file);
  assert.deepEqual(store.get(), { enabled: false, rules: [], allowlist: [] }, 'half-written JSON must not take the window down');
});

test('a valid file round-trips, including the switch', () => {
  const file = fresh();
  new AdblockStore(file).setEnabled(true);
  const reopened = new AdblockStore(file);
  assert.equal(reopened.get().enabled, true);
});

test('sanitising drops what cannot be a rule and keeps what can', () => {
  const state = sanitizeAdblockState({
    enabled: 'yes',
    rules: ['||ads.example^', '', '   ', 'x'.repeat(5000), 'bad\u0000rule', '||ads.example^'],
    allowlist: ['Example.com', '.example.org', 'not a host', 'localhost', ''],
  });

  assert.equal(state.enabled, false, 'only a real boolean turns it on');
  assert.deepEqual(state.rules, ['||ads.example^'], 'overlong, control-character and duplicate rules are dropped');
  assert.deepEqual(state.allowlist, ['example.com', 'example.org'], 'hosts are lowercased, de-dotted, and must have a dot');
});

test('adding the same rule twice keeps one copy, because the list is a set of intentions', () => {
  const store = new AdblockStore(fresh());
  store.addRule('||ads.example^');
  const after = store.addRule('||ads.example^');
  assert.deepEqual(after.rules, ['||ads.example^']);
});

test('a rule with a control character is refused at the door, not at load', () => {
  const store = new AdblockStore(fresh());
  // Built at runtime on purpose. Writing the escape into the source looked right and was silently wrong:
  // the compiled file carried a real BEL that did not survive the round trip this toolchain puts string
  // literals through, so the test was asserting against a rule that no longer had a control character in
  // it - it stored the string, the assertion failed, and the failure pointed at the store instead of at
  // the fixture. A test that builds its own hostile input cannot be quietly sanitised by the build.
  const after = store.addRule('||ads' + String.fromCharCode(7) + '.example^')
  // Counted rather than compared: the assertion message would otherwise carry a control character,
  // and a control character in a TAP diagnostic corrupts the line it is printed on - the runner then
  // reports a failure that did not happen. The rule is the same; only the shape of the report changes.
  assert.equal(after.rules.length, 0, 'a rule with a control character must not be stored')
});

test('per-site exemption is by host, and a non-web scheme cannot be exempted', () => {
  const store = new AdblockStore(fresh());
  store.setSiteAllowed('example.com', true);
  assert.equal(store.isSiteAllowed('example.com'), true);
  assert.equal(store.isSiteAllowed('EXAMPLE.com'), true, 'hosts are case-insensitive');

  // `aster://newtab` has no host, so there is nothing that could be allowlisted - which keeps the app's own
  // surfaces outside the reach of a rules file.
  store.setSiteAllowed('aster://newtab', true);
  assert.deepEqual(store.get().allowlist, ['example.com']);

  store.setSiteAllowed('example.com', false);
  assert.deepEqual(store.get().allowlist, []);
});

test('a write that changes nothing does not touch the file', () => {
  const file = fresh();
  const store = new AdblockStore(file);
  store.setEnabled(false);
  let written = true;
  try {
    readFileSync(file, 'utf8');
  } catch {
    written = false;
  }
  assert.equal(written, false, 'no change, no write - a file rewritten on every read is a file that can be lost mid-write');
});

test('the caps hold, so one pasted list cannot grow the file without limit', () => {
  const rules = Array.from({ length: 5100 }, (_, index) => '||host' + index + '.example^');
  const state = sanitizeAdblockState({ enabled: true, rules, allowlist: [] });
  assert.equal(state.rules.length, 5000);
});
