// What the site panel shows, decided without React.
//
// The panel's only job is to say what is true about the connection, and the one thing it must never do
// is turn a missing fact into a padlock. That is decided here, in a pure function, so it can be tested
// without a window: the component below just draws rows.
//
// The verdict's shape comes from `src/shared/site-info.ts` - one definition, written once, compiled by both
// processes. This file only maps it to catalog keys and cell values.

import type { CertificateSummary, SiteTrust, TrustReason } from '../../shared/site-info.js';

/** The reasons the main process can give, re-exported so this module's callers need one import. */
export type PanelReason = TrustReason;
export type PanelSummary = CertificateSummary;
export type PanelTrust = SiteTrust;

/** A cell's value: text, a timestamp to format for the reader's locale, or "we do not have this". */
export type CellValue =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'date'; readonly at: number }
  | { readonly kind: 'unknown' };

export interface PanelRow {
  /** Catalog key for the row's label. */
  readonly labelKey: string;
  readonly value: CellValue;
}

export interface PanelModel {
  /** Headline: secure / not secure / unknown. */
  readonly headingKey: string;
  /** The reason under the headline, or `null` when the headline already says everything. */
  readonly detailKey: string | null;
  readonly rows: readonly PanelRow[];
}

/** Reason to catalog key. Exhaustive on purpose: a new reason cannot compile without its sentence. */
export const REASON_KEYS: Readonly<Record<PanelReason, string>> = {
  'no-clock': 'site.reason.noClock',
  'no-page': 'site.reason.noPage',
  'internal-page': 'site.reason.internalPage',
  'no-tls': 'site.reason.noTls',
  'no-certificate': 'site.reason.noCertificate',
  'no-verification': 'site.reason.noVerification',
  'verification-failed': 'site.reason.verificationFailed',
  'not-yet-valid': 'site.reason.notYetValid',
  expired: 'site.reason.expired',
  'unparsable-dates': 'site.reason.unparsableDates',
};

const text = (value: string | null): CellValue =>
  value === null || value.trim() === '' ? { kind: 'unknown' } : { kind: 'text', text: value };

const date = (at: number | null): CellValue => (at === null ? { kind: 'unknown' } : { kind: 'date', at });

const rowsFor = (summary: PanelSummary | null): readonly PanelRow[] => [
  { labelKey: 'site.row.subject', value: text(summary?.subject ?? null) },
  { labelKey: 'site.row.issuer', value: text(summary?.issuer ?? null) },
  { labelKey: 'site.row.validFrom', value: date(summary?.validFrom ?? null) },
  { labelKey: 'site.row.validTo', value: date(summary?.validTo ?? null) },
  { labelKey: 'site.row.fingerprint', value: text(summary?.fingerprint ?? null) },
];

/** The reason's sentence key. Indexing the Record returns `string | undefined` under the node config,
 * which enables `noUncheckedIndexedAccess`; falling back to the generic unknown key keeps the promise
 * that a reason is never silently dropped from the panel. */
const reasonKey = (reason: TrustReason): string => REASON_KEYS[reason] ?? 'site.reason.noVerification';

/**
 * The panel's content.
 *
 * `null` means the renderer has not received an answer yet - the tab is still loading, or the bridge is
 * not there. That is a third state on purpose: it is not "unknown because we looked and could not tell",
 * and it must not be drawn as either a padlock or a warning.
 */
export const panelModel = (trust: PanelTrust | null): PanelModel => {
  if (trust === null) {
    return {
      headingKey: 'site.heading.pending',
      detailKey: 'site.reason.notAsked',
      rows: rowsFor(null),
    };
  }

  if (trust.kind === 'unknown') {
    return {
      headingKey: 'site.heading.unknown',
      detailKey: reasonKey(trust.reason),
      rows: rowsFor(trust.summary),
    };
  }

  if (trust.secure) {
    return { headingKey: 'site.heading.secure', detailKey: null, rows: rowsFor(trust.summary) };
  }

  return {
    headingKey: 'site.heading.insecure',
    detailKey: reasonKey(trust.reason),
    rows: rowsFor(trust.summary),
  };
};
