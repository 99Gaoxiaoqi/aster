import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  TRUST_REASONS,
  siteTrust,
  summarizeCertificate,
  type SiteTrust,
  type SiteTrustInput,
  type TrustReason,
} from '../src/main/site-trust.js';

// A moment in milliseconds, and the same moment in the seconds Electron reports.
const NOW = 1_700_000_000_000;
const NOW_SECONDS = NOW / 1000;

const valid = (overrides: Partial<SiteTrustInput> = {}): SiteTrustInput => ({
  url: 'https://example.com/',
  certificate: {
    subjectName: 'example.com',
    issuerName: 'Example CA',
    validStart: NOW_SECONDS - 86_400,
    validExpiry: NOW_SECONDS + 86_400,
    fingerprint: 'AB:CD:EF',
  },
  verification: 'net::OK',
  checkedAt: NOW,
  ...overrides,
});

test('a certificate that verified inside its window is the one case we call secure', () => {
  const trust = siteTrust(valid());
  assert.equal(trust.kind, 'known');
  if (trust.kind !== 'known') throw new Error('unreachable');
  assert.equal(trust.secure, true);
  assert.equal(trust.reason, null);
  assert.equal(trust.summary.subject, 'example.com');
});

test('an invalid certificate is never reported as safe - the requirement, stated as a test', () => {
  const trust = siteTrust(valid({ verification: 'net::ERR_CERT_AUTHORITY_INVALID' }));
  assert.equal(trust.kind, 'known');
  if (trust.kind !== 'known') throw new Error('unreachable');
  assert.equal(trust.secure, false);
  assert.equal(trust.reason, 'verification-failed');
});

test('an expired certificate is not safe even when Chromium said the chain verified', () => {
  const trust = siteTrust(
    valid({
      certificate: {
        subjectName: 'example.com',
        issuerName: 'Example CA',
        validStart: NOW_SECONDS - 172_800,
        validExpiry: NOW_SECONDS - 60,
      },
    }),
  );
  assert.equal(trust.kind, 'known');
  if (trust.kind !== 'known') throw new Error('unreachable');
  assert.equal(trust.secure, false);
  assert.equal(trust.reason, 'expired');
});

test('a certificate that is not valid yet is not safe', () => {
  const trust = siteTrust(
    valid({
      certificate: {
        subjectName: 'example.com',
        validStart: NOW_SECONDS + 3_600,
        validExpiry: NOW_SECONDS + 86_400,
      },
    }),
  );
  assert.equal(trust.kind, 'known');
  if (trust.kind !== 'known') throw new Error('unreachable');
  assert.equal(trust.secure, false);
  assert.equal(trust.reason, 'not-yet-valid');
});

test('Electron reports seconds; reading them as milliseconds would make this certificate look expired', () => {
  const trust = siteTrust(valid());
  assert.equal(trust.kind, 'known');
  if (trust.kind !== 'known') throw new Error('unreachable');
  assert.equal(trust.secure, true);
  const summary = trust.summary;
  assert.ok(summary !== null);
  // validStart was NOW/1000. If seconds were read as milliseconds the value below would be ~1970.
  assert.equal(summary.validFrom, NOW - 86_400_000);
  assert.equal(summary.validTo, NOW + 86_400_000);
});

test('https with no certificate fact is unknown, and an unknown answer has no secure field', () => {
  const trust = siteTrust(valid({ certificate: null }));
  assert.equal(trust.kind, 'unknown');
  assert.equal(trust.reason, 'no-certificate');
  // The type has no `secure`, so this is a compile-time guarantee as well as a runtime one.
  assert.equal('secure' in trust, false);
});

test('a certificate with nobody reporting a verdict is unknown, not secure', () => {
  const trust = siteTrust(valid({ verification: null }));
  assert.equal(trust.kind, 'unknown');
  assert.equal(trust.reason, 'no-verification');
  assert.equal('secure' in trust, false);
});

test('a missing clock is red, not a zero that happens to fall before every expiry', () => {
  const trust = siteTrust(valid({ checkedAt: null }));
  assert.equal(trust.kind, 'unknown');
  assert.equal(trust.reason, 'no-clock');
  assert.equal('secure' in trust, false);
});

test('a verified certificate for an unnamed page is unknown: we do not know what it describes', () => {
  // The certificate can be genuine and still irrelevant - one cert per host, one answer per tab.
  // Without a url this answer would put a padlock on the address bar of a tab nobody can name.
  const trust = siteTrust(valid({ url: null }));
  assert.equal(trust.kind, 'unknown');
  assert.equal(trust.reason, 'no-page');
  assert.equal('secure' in trust, false);
});

test('an internal page is unknown rather than insecure: there is no connection to judge', () => {
  const trust = siteTrust(valid({ url: 'aster://newtab', certificate: null, verification: null }));
  assert.equal(trust.kind, 'unknown');
  assert.equal(trust.reason, 'internal-page');
});

test('plain http is known to be unencrypted: a real no, not a missing fact', () => {
  const trust = siteTrust(valid({ url: 'http://example.com/', certificate: null, verification: null }));
  assert.equal(trust.kind, 'known');
  if (trust.kind !== 'known') throw new Error('unreachable');
  assert.equal(trust.secure, false);
  assert.equal(trust.reason, 'no-tls');
});

test('a verified certificate with no subject or issuer is still secure, but its summary says so', () => {
  // Incomplete description is not incomplete verification; conflating them would hide a good
  // connection behind an "unknown" panel every time a CA omits a field.
  const trust = siteTrust(
    valid({
      certificate: {
        subjectName: null,
        issuerName: '   ',
        validStart: NOW_SECONDS - 60,
        validExpiry: NOW_SECONDS + 60,
      },
    }),
  );
  assert.equal(trust.kind, 'known');
  if (trust.kind !== 'known') throw new Error('unreachable');
  assert.equal(trust.secure, true);
  assert.equal(trust.summary.subject, null);
  assert.equal(trust.summary.issuer, null);
});

test('dates that cannot be read are a refusal to answer, not an expiry at zero', () => {
  const trust = siteTrust(
    valid({
      certificate: { subjectName: 'example.com', validStart: 0, validExpiry: -1 },
    }),
  );
  assert.equal(trust.kind, 'known');
  if (trust.kind !== 'known') throw new Error('unreachable');
  assert.equal(trust.secure, false);
  assert.equal(trust.reason, 'unparsable-dates');
  assert.equal(trust.summary?.validTo, null);
});

test('every reason the union declares is in the list, and the list has no strays', () => {
  // Keeps `TRUST_REASONS` (used by a coverage table) equal to the type that the code narrows on.
  const reached = new Set<TrustReason>();
  const push = (trust: SiteTrust): void => {
    if (trust.kind === 'unknown') reached.add(trust.reason);
    else if (trust.secure === false) reached.add(trust.reason);
  };
  push(siteTrust(valid()));
  push(siteTrust(valid({ checkedAt: null })));
  push(siteTrust(valid({ url: null })));
  push(siteTrust(valid({ url: 'aster://settings', certificate: null, verification: null })));
  push(siteTrust(valid({ url: 'http://example.com/', certificate: null, verification: null })));
  push(siteTrust(valid({ certificate: null })));
  push(siteTrust(valid({ verification: null })));
  push(siteTrust(valid({ verification: 'net::ERR_CERT_DATE_INVALID' })));
  push(siteTrust(valid({ certificate: { validStart: NOW_SECONDS + 60, validExpiry: NOW_SECONDS + 120 } })));
  push(siteTrust(valid({ certificate: { validStart: NOW_SECONDS - 120, validExpiry: NOW_SECONDS - 60 } })));
  push(siteTrust(valid({ certificate: { validStart: 0, validExpiry: 0 } })));
  assert.deepEqual([...reached].sort(), [...TRUST_REASONS].sort());
});

test('the module reads nothing: no electron import, no socket, no request', () => {
  // "Read only" as a property of the file, because a promise in a comment is not checkable.
  const source = readFileSync('src/main/site-trust.ts', 'utf8');
  for (const forbidden of ["from 'electron'", "require('electron')", 'net.request', 'fetch(', 'http.request']) {
    assert.equal(source.includes(forbidden), false, `site-trust.ts must not contain ${forbidden}`);
  }
});

test('summarising a null certificate is null rather than a zero-filled object', () => {
  assert.equal(summarizeCertificate(null), null);
});

test('an unknown answer cannot be read as secure without narrowing first', () => {
  const trust = siteTrust(valid({ certificate: null }));
  // @ts-expect-error - `secure` does not exist on the unknown branch; narrowing is mandatory.
  assert.equal(trust.secure, undefined);

  // Positive control: after narrowing, the same property access compiles and runs.
  if (trust.kind === 'known') assert.equal(trust.secure, false);
});
