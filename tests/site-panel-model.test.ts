import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import { TRUST_REASONS, siteTrust, type SiteTrust } from '../src/main/site-trust.js';
import {
  REASON_KEYS,
  panelModel,
  type PanelSummary,
  type PanelTrust,
} from '../src/renderer/src/site-panel-model.js';

/**
 * The two-way check that makes a copied type safe.
 *
 * `PanelTrust` lives in the renderer because the renderer cannot import `src/main` (tsconfig.web lists
 * only the renderer and `src/shared`). A copy that nobody checks is a copy that drifts, so each direction
 * is asserted here: if main gains a variant the renderer does not know, or the renderer invents one main
 * cannot produce, one of these two functions stops compiling.
 */
const asPanel = (trust: SiteTrust): PanelTrust => trust;
const asMain = (trust: PanelTrust): SiteTrust => trust;

const NOW = 1_700_000_000_000;
const NOW_SECONDS = NOW / 1000;

const validTrust = (): SiteTrust =>
  siteTrust({
    url: 'https://example.com/',
    certificate: {
      subjectName: 'example.com',
      issuerName: 'Example CA',
      validStart: NOW_SECONDS - 60,
      validExpiry: NOW_SECONDS + 60,
      fingerprint: 'AB:CD',
    },
    verification: 'net::OK',
    checkedAt: NOW,
  });

const summary = (overrides: Partial<PanelSummary> = {}): PanelSummary => ({
  subject: 'example.com',
  issuer: 'Example CA',
  validFrom: NOW - 60_000,
  validTo: NOW + 60_000,
  fingerprint: 'AB:CD',
  ...overrides,
});

test('nothing has arrived yet: pending, with no padlock and every row unknown', () => {
  const model = panelModel(null);
  assert.equal(model.headingKey, 'site.heading.pending');
  assert.equal(model.detailKey, 'site.reason.notAsked');
  assert.equal(model.rows.length, 5);
  assert.deepEqual(
    model.rows.map((row) => row.value.kind),
    ['unknown', 'unknown', 'unknown', 'unknown', 'unknown'],
  );
});

test('an unknown verdict never renders as secure, even when the certificate looks plausible', () => {
  const trust = asPanel(siteTrust({ url: 'https://example.com/', certificate: null, verification: null, checkedAt: NOW }));
  const model = panelModel(trust);
  assert.equal(model.headingKey, 'site.heading.unknown');
  assert.equal(model.headingKey.includes('secure'), false);
  assert.equal(model.detailKey, 'site.reason.noCertificate');
});

test('an invalid certificate renders as not secure, with its reason', () => {
  const trust = asPanel(
    siteTrust({
      url: 'https://example.com/',
      certificate: { subjectName: 'example.com', validStart: NOW_SECONDS - 60, validExpiry: NOW_SECONDS + 60 },
      verification: 'net::ERR_CERT_AUTHORITY_INVALID',
      checkedAt: NOW,
    }),
  );
  const model = panelModel(trust);
  assert.equal(model.headingKey, 'site.heading.insecure');
  assert.equal(model.detailKey, 'site.reason.verificationFailed');
});

test('a valid certificate renders as secure with values in every row', () => {
  const model = panelModel(asPanel(validTrust()));
  assert.equal(model.headingKey, 'site.heading.secure');
  assert.equal(model.detailKey, null);
  assert.deepEqual(
    model.rows.map((row) => row.value.kind),
    ['text', 'text', 'date', 'date', 'text'],
  );
});

test('a missing field is unknown, not an empty string that reads as "nothing to report"', () => {
  const model = panelModel({
    kind: 'known',
    secure: true,
    reason: null,
    summary: summary({ subject: null, issuer: '   ', fingerprint: null, validTo: null }),
  });
  const values = model.rows.map((row) => row.value);
  assert.deepEqual(values[0], { kind: 'unknown' });
  assert.deepEqual(values[1], { kind: 'unknown' });
  assert.deepEqual(values[3], { kind: 'unknown' });
  assert.deepEqual(values[4], { kind: 'unknown' });
  // The two rows that do have a value stay real values.
  assert.deepEqual(values[2], { kind: 'date', at: NOW - 60_000 });
});

test('every reason the main process can give has exactly one catalog key', () => {
  // The Record makes this a compile-time obligation; this loop makes it a runtime one too, for the case
  // where someone widens the type with a cast.
  assert.deepEqual(Object.keys(REASON_KEYS).sort(), [...TRUST_REASONS].sort());
  for (const key of Object.values(REASON_KEYS)) assert.match(key, /^site\.reason\./);
});

test('every key the model emits exists in both catalogs, and the catalogs agree on the key set', () => {
  const source = readFileSync('src/renderer/src/messages.ts', 'utf8');
  const keys = new Set<string>();
  const collect = (model: ReturnType<typeof panelModel>): void => {
    keys.add(model.headingKey);
    if (model.detailKey !== null) keys.add(model.detailKey);
    for (const row of model.rows) keys.add(row.labelKey);
  };
  collect(panelModel(null));
  collect(panelModel(asPanel(validTrust())));
  collect(panelModel(asPanel(siteTrust({ url: null, certificate: null, verification: null, checkedAt: NOW }))));
  collect(
    panelModel(
      asPanel(siteTrust({ url: 'https://example.com/', certificate: null, verification: null, checkedAt: NOW })),
    ),
  );

  for (const key of keys) {
    const occurrences = source.split("'" + key + "':").length - 1;
    assert.equal(occurrences, 2, `${key} must appear once in zhCN and once in en, found ${occurrences}`);
  }
  // A check that extracts nothing must not pass. The three models cover: a pending heading, an unknown
  // heading with its reason, a secure heading, and all five row labels - ten keys today. Naming them is
  // stronger than a count, which would pass if the model silently dropped a row and gained another.
  for (const required of [
    'site.heading.pending',
    'site.reason.notAsked',
    'site.heading.unknown',
    'site.heading.secure',
    'site.reason.noPage',
    'site.reason.noCertificate',
    'site.row.subject',
    'site.row.issuer',
    'site.row.validFrom',
    'site.row.validTo',
    'site.row.fingerprint',
  ]) {
    assert.equal(keys.has(required), true, `${required} was not collected; the model changed shape`);
  }
});

test('the panel component reads no trust rule of its own', () => {
  // The verdict belongs to the main process. If the component ever decides, two implementations exist and
  // the one on screen is not the one under test.
  const source = readFileSync('src/renderer/src/site-panel.tsx', 'utf8');
  for (const forbidden of ['validStart', 'validExpiry', 'net::OK', "=== 'https'", 'verification-failed']) {
    assert.equal(source.includes(forbidden), false, `site-panel.tsx must not contain ${forbidden}`);
  }
  // And the model does not fetch: it is handed an answer.
  const model = readFileSync('src/renderer/src/site-panel-model.ts', 'utf8');
  for (const forbidden of ['fetch(', 'window.aster', 'ipcRenderer']) {
    assert.equal(model.includes(forbidden), false, `site-panel-model.ts must not contain ${forbidden}`);
  }
});

test('the two-way type check is exercised at runtime, not just compiled', () => {
  const roundTrip = asPanel(asMain(asPanel(validTrust())));
  assert.equal(roundTrip.kind, 'known');
  if (roundTrip.kind !== 'known') throw new Error('unreachable');
  assert.equal(roundTrip.secure, true);
});
