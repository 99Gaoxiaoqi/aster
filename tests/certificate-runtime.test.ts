import test from 'node:test'
import assert from 'node:assert/strict'
import {
  bypassCertificateForSession,
  certificateContinueToken,
  consumeCertificateContinue,
  ensureCertificateVerifier,
  isCertificateBypassed,
  recordCertificateFailure
} from '../src/main/certificate-runtime'

test('a continuation token is one-time, per-session and only issued for a recorded failure', () => {
  const session = {} as any
  const other = {} as any
  assert.equal(certificateContinueToken('https://not-recorded.test/'), null)
  recordCertificateFailure(session, 'https://bad.test/path')
  const token = certificateContinueToken('https://bad.test/path')
  assert.notEqual(token, null)
  assert.equal(isCertificateBypassed(session, 'https://bad.test/other'), false)
  assert.equal(consumeCertificateContinue(token!), 'https://bad.test/path')
  assert.equal(consumeCertificateContinue(token!), null)
  assert.equal(isCertificateBypassed(session, 'https://bad.test/other'), true)
  assert.equal(isCertificateBypassed(other, 'https://bad.test/other'), false)
  assert.equal(bypassCertificateForSession(session, 'javascript:alert(1)'), false)
})

test('verifier keeps Chromium result unless a session bypasses it', () => {
  const session = { setCertificateVerifyProc: (proc: unknown) => { (session as any).proc = proc } } as any
  ensureCertificateVerifier(session)
  let result: number | null = null
  ;(session as any).proc({}, (value: number) => { result = value })
  assert.equal(result, -3)
})
