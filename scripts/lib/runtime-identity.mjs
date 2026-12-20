/**
 * Pure decisions for the Kaze Electron fork checks.
 *
 * The version number alone cannot tell the fork from stock Electron: both report 45.3.0. The binary
 * SHA-256 is the identity. Keep these decisions pure so tests can prove stock is rejected and the
 * fork is accepted without replacing the real `node_modules/electron`.
 */
import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'

export const FORK_RELEASE = 'v45.3.0-kaze.2'
export const FORK_VERSION = '45.3.0'
export const FORK_ZIP_SHA256 = '4311b1a073ccc650fe9ee414c1ea1220ee240e2802ee43e14f08d7cf26384d0e'
export const FORK_EXE_SHA256 = '2c6ce784e052b77e108a86962c5abd68562423c930273bebf158d1df2c6b6a4b'

export const normalizeSha256 = (value) => String(value ?? '').trim().toLowerCase()

export function judgeInstalledRuntime({ version, sha256, wantedVersion = FORK_VERSION, forkSha256 = FORK_EXE_SHA256 }) {
  const actualVersion = String(version ?? '').trim()
  const actualHash = normalizeSha256(sha256)
  const wantedHash = normalizeSha256(forkSha256)

  if (actualHash === '') {
    return { ok: false, status: 'missing', message: 'Electron binary is missing or unreadable' }
  }
  if (actualHash === wantedHash) {
    const label = actualVersion === '' ? 'version unreadable' : actualVersion
    return { ok: true, status: 'fork', message: `Kaze Electron fork ${label} (${actualHash.slice(0, 16)}...)` }
  }
  if (actualVersion === wantedVersion) {
    return {
      ok: false,
      status: 'stock',
      message: `stock Electron ${actualVersion} (sha256 ${actualHash.slice(0, 16)}...) is not the Kaze fork; dev=stock Electron, not identity evidence`
    }
  }
  return {
    ok: false,
    status: 'other',
    message: `Electron ${actualVersion || 'unknown version'} (sha256 ${actualHash.slice(0, 16)}...) is not the pinned Kaze fork ${wantedVersion}`
  }
}

export function judgeReleaseBinary({ sha256, forkSha256 = FORK_EXE_SHA256 }) {
  const actualHash = normalizeSha256(sha256)
  const wantedHash = normalizeSha256(forkSha256)
  if (actualHash === '') {
    return { ok: false, status: 'missing', message: 'release/win-unpacked/Aster.exe is missing or unreadable' }
  }
  if (actualHash === wantedHash) {
    return { ok: true, status: 'fork', message: `Aster.exe matches Kaze fork electron.exe (${actualHash.slice(0, 16)}...)` }
  }
  return {
    ok: false,
    status: 'mismatch',
    message: `Aster.exe sha256 ${actualHash} does not match Kaze fork electron.exe ${wantedHash}`
  }
}

export function sha256File(file) {
  return new Promise((resolve, reject) => {
    const hash = createHash('sha256')
    const stream = createReadStream(file)
    stream.on('data', (chunk) => hash.update(chunk))
    stream.on('error', reject)
    stream.on('end', () => resolve(hash.digest('hex')))
  })
}
