import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const root = process.env.ASTER_REPO_ROOT ?? process.cwd()
const requireFrom = createRequire(pathToFileURL(path.join(root, 'package.json')))
const runtimeIdentity = requireFrom(path.join(root, 'scripts', 'lib', 'runtime-identity.mjs')) as {
  FORK_EXE_SHA256: string
  judgeInstalledRuntime: (input: { version: string; sha256: string }) => { ok: boolean; status: string; message: string }
  judgeReleaseBinary: (input: { sha256: string }) => { ok: boolean; status: string; message: string }
  sha256File: (file: string) => Promise<string>
}

test('runtime check accepts the pinned Kaze fork by binary hash', () => {
  const verdict = runtimeIdentity.judgeInstalledRuntime({
    version: '45.3.0',
    sha256: runtimeIdentity.FORK_EXE_SHA256
  })
  assert.equal(verdict.ok, true)
  assert.equal(verdict.status, 'fork')
  assert.match(verdict.message, /Kaze Electron fork/)
})

test('runtime check rejects stock Electron 45.3.0 with the same version number', () => {
  const verdict = runtimeIdentity.judgeInstalledRuntime({
    version: '45.3.0',
    sha256: '0'.repeat(64)
  })
  assert.equal(verdict.ok, false)
  assert.equal(verdict.status, 'stock')
  assert.match(verdict.message, /not identity evidence/)
})

test('runtime check rejects a missing binary', () => {
  const verdict = runtimeIdentity.judgeInstalledRuntime({ version: '', sha256: '' })
  assert.equal(verdict.ok, false)
  assert.equal(verdict.status, 'missing')
})

test('release check accepts the fork binary hash', () => {
  const verdict = runtimeIdentity.judgeReleaseBinary({ sha256: runtimeIdentity.FORK_EXE_SHA256 })
  assert.equal(verdict.ok, true)
  assert.equal(verdict.status, 'fork')
})

test('release check rejects a non-fork Aster.exe hash', () => {
  const verdict = runtimeIdentity.judgeReleaseBinary({ sha256: 'f'.repeat(64) })
  assert.equal(verdict.ok, false)
  assert.equal(verdict.status, 'mismatch')
  assert.match(verdict.message, /does not match Kaze fork/)
})

test('sha256File hashes a file', async () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'aster-runtime-identity-'))
  try {
    const file = path.join(dir, 'abc.bin')
    writeFileSync(file, 'abc')
    assert.equal(
      await runtimeIdentity.sha256File(file),
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
    )
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
