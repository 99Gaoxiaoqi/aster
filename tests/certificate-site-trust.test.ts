import test from 'node:test'
import assert from 'node:assert/strict'
import { siteTrust } from '../src/main/site-trust'
import { certificateTrustFailure, consumeCertificateContinue, certificateContinueToken, recordCertificateFailure } from '../src/main/certificate-runtime'

test('a recorded certificate failure stays non-OK for site trust after continue', () => {
  const session = {} as any
  recordCertificateFailure(session, 'https://self-signed.test/path', 'net::ERR_CERT_AUTHORITY_INVALID')
  assert.equal(certificateTrustFailure(session, 'https://self-signed.test/other'), 'net::ERR_CERT_AUTHORITY_INVALID')
  const token = certificateContinueToken('https://self-signed.test/path')
  assert.notEqual(token, null)
  assert.equal(consumeCertificateContinue(token!), 'https://self-signed.test/path')
  const verification = certificateTrustFailure(session, 'https://self-signed.test/other')
  assert.equal(verification, 'net::ERR_CERT_AUTHORITY_INVALID')
  const verdict = siteTrust({
    url: 'https://self-signed.test/other',
    certificate: { subjectName: 'self', issuerName: 'self', validStart: 1, validExpiry: 4_000_000_000, fingerprint: 'aa' },
    verification,
    checkedAt: Date.now()
  })
  assert.equal(verdict.kind === 'known' ? verdict.secure : false, false)
})
