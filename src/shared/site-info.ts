// The shape of a connection's verdict, shared by the two sides that need it.
//
// The main process decides (`src/main/site-trust.ts`); the renderer draws (`src/renderer/src/site-panel.tsx`).
// Only the result crosses, so only the result is here: the inputs stay in main, and the sentences stay in
// the renderer's catalog. Platform-neutral by construction - this file is compiled by both tsconfig.node
// and tsconfig.web, and the web one has no node types at all.

/** Why a connection is not simply "safe". Codes, not sentences: the words belong to the catalog. */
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
  | 'unparsable-dates'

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
  'unparsable-dates'
]

export interface CertificateSummary {
  readonly subject: string | null
  readonly issuer: string | null
  readonly validFrom: number | null
  readonly validTo: number | null
  readonly fingerprint: string | null
}

/**
 * What we can honestly say. The `unknown` branch has no `secure` field on purpose: drawing a padlock
 * requires narrowing `kind` first, so "we could not tell" cannot be rendered as "safe" by accident.
 */
export type SiteTrust =
  | { readonly kind: 'unknown'; readonly reason: TrustReason; readonly summary: CertificateSummary | null }
  | { readonly kind: 'known'; readonly secure: true; readonly reason: null; readonly summary: CertificateSummary }
  | {
      readonly kind: 'known'
      readonly secure: false
      readonly reason: TrustReason
      readonly summary: CertificateSummary | null
    }