// Site trust: what we can honestly say about the connection behind the page in the address bar.
//
// The rule that shapes this module: **"we could not tell" is not "safe"**. A certificate panel that
// defaults to a padlock when the facts are missing is worse than no panel, because it manufactures
// confidence. So the result is a discriminated union: an `unknown` answer has no `secure` field at
// all, and a caller that wants to draw a padlock has to narrow `kind` first.
//
// The module is pure on purpose, like `link-routes`: it takes the facts Electron already produced and
// says what they amount to. It performs no IO and no network request, so it can be tested with literal
// inputs and so "read only" is a property of the code rather than a promise in a comment.
//
// Where the facts come from (the owner of the tab supplies them; this module never reaches for them):
//
//   session.setCertificateVerifyProc   callback(-3) keeps Chromium's own verdict, and the request
//                                      carries `certificate` plus `verificationResult` ('net::OK')
//   app.on('certificate-error')        fires only on failure; `certificate` is still populated
//
// Electron's `Certificate.validStart` / `validExpiry` are **seconds**, not milliseconds. Reading them
// as milliseconds makes every real certificate look like it expired in 1970, which is why the
// conversion lives in one place (`toMillis`) and is covered by a test that would fail without it.

/** Why the connection is not simply "safe". Codes only: the words live in the renderer's catalog. */
export type TrustReason =
  | 'no-clock'
  | 'no-page'
  | 'internal-page'
  | 'no-tls'
  | 'no-certificate'
  | 'no-verification'
  | 'verification-failed'
  | 'not-yet-valid'
  | 'expired'
  | 'unparsable-dates';

/** Every reason, so a test can prove the list and the union have not drifted apart. */
export const TRUST_REASONS: readonly TrustReason[] = [
  'no-clock',
  'no-page',
  'internal-page',
  'no-tls',
  'no-certificate',
  'no-verification',
  'verification-failed',
  'not-yet-valid',
  'expired',
  'unparsable-dates',
];

/**
 * The parts of Electron's `Certificate` that a panel shows. Every field may be missing: a partial
 * certificate is a partial description, never an implicit "fine".
 */
export interface CertificateFacts {
  readonly subjectName?: string | null;
  readonly issuerName?: string | null;
  /** Seconds since the epoch, as Electron reports it. */
  readonly validStart?: number | null;
  /** Seconds since the epoch, as Electron reports it. */
  readonly validExpiry?: number | null;
  readonly fingerprint?: string | null;
}

/** Descriptive fields in milliseconds, with `null` where the certificate did not carry the field. */
export interface CertificateSummary {
  readonly subject: string | null;
  readonly issuer: string | null;
  readonly validFrom: number | null;
  readonly validTo: number | null;
  readonly fingerprint: string | null;
}

export interface SiteTrustInput {
  /** The page's url, or `null` when the tab has not settled on one yet. */
  readonly url: string | null;
  readonly certificate: CertificateFacts | null;
  /** Chromium's verdict as Electron spells it, e.g. `net::OK`. `null` means nobody reported one. */
  readonly verification: string | null;
  /** Milliseconds since the epoch, from the caller's clock. `null` means "we do not know when". */
  readonly checkedAt: number | null;
}

export type SiteTrust =
  | { readonly kind: 'unknown'; readonly reason: TrustReason; readonly summary: CertificateSummary | null }
  | { readonly kind: 'known'; readonly secure: true; readonly reason: null; readonly summary: CertificateSummary }
  | {
      readonly kind: 'known';
      readonly secure: false;
      readonly reason: TrustReason;
      readonly summary: CertificateSummary | null;
    };

/** Chromium's spelling of "the certificate verified". Anything else is not a success. */
const VERIFIED = 'net::OK';

/** Seconds to milliseconds, refusing values that cannot be a real timestamp. */
const toMillis = (seconds: number | null | undefined): number | null => {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null;
  return seconds * 1000;
};

const text = (value: string | null | undefined): string | null => {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
};

/** The descriptive half. Never throws: a certificate we cannot read still yields a summary of nulls. */
export const summarizeCertificate = (certificate: CertificateFacts | null): CertificateSummary | null => {
  if (certificate === null) return null;
  return {
    subject: text(certificate.subjectName),
    issuer: text(certificate.issuerName),
    validFrom: toMillis(certificate.validStart),
    validTo: toMillis(certificate.validExpiry),
    fingerprint: text(certificate.fingerprint),
  };
};

const scheme = (url: string): string => {
  // No `!` here: `match[1]` is `string | undefined` under `noUncheckedIndexedAccess`, which only the
  // node config enables. A non-null assertion would compile in all three and hide a real case.
  const found = /^([a-z][a-z0-9+.-]*):/i.exec(url.trim())?.[1];
  return found === undefined ? '' : found.toLowerCase();
};

const unknown = (reason: TrustReason, summary: CertificateSummary | null = null): SiteTrust => ({
  kind: 'unknown',
  reason,
  summary,
});

/**
 * What we can say about the connection.
 *
 * Order matters: each branch answers a question that must be settled before the next one can be
 * asked. "When did we look" comes first because a validity window is meaningless without a clock,
 * and "is this even a network page" before any certificate question.
 */
export const siteTrust = (input: SiteTrustInput): SiteTrust => {
  const summary = summarizeCertificate(input.certificate);

  // Without a clock, a certificate's validity window cannot be judged, and inventing one would let
  // an expired certificate pass. This is a caller bug, and it must not look like a green light.
  if (input.checkedAt === null || !Number.isFinite(input.checkedAt)) return unknown('no-clock', summary);

  const pageScheme = input.url === null ? '' : scheme(input.url);

  // No url at all means we do not know which page this answer describes. A verified certificate for
  // *some* host would otherwise read as a padlock on the address bar of an unnamed tab.
  if (input.url === null) return unknown('no-page', summary);

  if (pageScheme === 'aster' || pageScheme === 'about' || pageScheme === 'devtools') {
    return unknown('internal-page', summary);
  }

  // Plain http is knowable and known to be unencrypted: this is a real "no", not a missing fact.
  if (pageScheme === 'http' || pageScheme === 'ws') {
    return { kind: 'known', secure: false, reason: 'no-tls', summary };
  }

  if (input.certificate === null) return unknown('no-certificate', null);
  if (input.verification === null) return unknown('no-verification', summary);
  if (input.verification !== VERIFIED) {
    return { kind: 'known', secure: false, reason: 'verification-failed', summary };
  }

  // Chromium said the chain verified. Its dates can still contradict that reading - a clock set
  // backwards, a stale cache - and when they do, the dates win, because they are checkable.
  if (summary === null || summary.validFrom === null || summary.validTo === null) {
    return { kind: 'known', secure: false, reason: 'unparsable-dates', summary };
  }
  if (input.checkedAt < summary.validFrom) {
    return { kind: 'known', secure: false, reason: 'not-yet-valid', summary };
  }
  if (input.checkedAt > summary.validTo) {
    return { kind: 'known', secure: false, reason: 'expired', summary };
  }

  return { kind: 'known', secure: true, reason: null, summary };
};

/** The channel request the owner of the tab wires: one tab in, one answer out. */
export interface SiteTrustRequest {
  readonly url: string | null;
  readonly certificate: CertificateFacts | null;
  readonly verification: string | null;
}
