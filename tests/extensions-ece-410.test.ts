/**
 * @kind contract
 *
 * electron-chrome-extensions 4.10.0 and its rebased patch, as installed:
 * the package is MIT (no GPL/Patron files, no runtime license gate), the two callers pass no
 * license option, and the 4.10.0 patch still carries the Windows native-messaging fixes
 * (including the WOW6432Node lookup that 4.10.0 dropped upstream).
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const ROOT = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const MODULE = join(ROOT, 'node_modules', 'electron-chrome-extensions')
const BUNDLE = join(MODULE, 'dist', 'cjs', 'index.js')
const PRELOAD = join(MODULE, 'dist', 'chrome-extension-api.preload.js')
const read = (file: string): string => readFileSync(file, 'utf8')
const readJson = (file: string): Record<string, unknown> => JSON.parse(read(file)) as Record<string, unknown>

test('the installed electron-chrome-extensions is 4.10.0 under MIT, with no GPL/Patron files', () => {
  const pkg = readJson(join(MODULE, 'package.json'))
  assert.equal(pkg['version'], '4.10.0')
  assert.equal(pkg['license'], 'MIT')
  const license = read(join(MODULE, 'LICENSE.md'))
  assert.match(license, /MIT License/)
  assert.match(license, /Copyright \(c\) 2021 Samuel Maddock/)
  assert.equal(existsSync(join(MODULE, 'LICENSE-GPL')), false)
  assert.equal(existsSync(join(MODULE, 'LICENSE-PATRON.md')), false)
})

test('the 4.10.0 bundle carries no runtime license gate', () => {
  const bundle = read(BUNDLE)
  assert.doesNotMatch(bundle, /checkLicense|VALID_LICENSES/)
  assert.doesNotMatch(bundle, /Missing 'license' property/)
})

test('neither extension setup call passes a license option to the library', () => {
  for (const file of ['src/main/extensions/host.ts', 'src/main/extensions/setup.ts']) {
    assert.doesNotMatch(read(join(ROOT, file)), /\blicense\s*:/, `${file} still passes a license option`)
  }
})

test('package.json and package-lock.json pin 4.10.0 as MIT', () => {
  const pkg = readJson(join(ROOT, 'package.json'))
  assert.equal((pkg['dependencies'] as Record<string, string>)['electron-chrome-extensions'], '4.10.0')
  const lock = readJson(join(ROOT, 'package-lock.json')) as {
    packages: Record<string, { version?: string; license?: string; resolved?: string }>
  }
  const entry = lock.packages['node_modules/electron-chrome-extensions']
  assert.equal(entry?.version, '4.10.0')
  assert.equal(entry?.license, 'MIT')
  assert.match(entry?.resolved ?? '', /electron-chrome-extensions-4\.10\.0\.tgz$/)
})

test('the rebased 4.10.0 patch keeps the Windows winreg/native-messaging fixes', () => {
  assert.equal(existsSync(join(ROOT, 'patches', 'electron-chrome-extensions+4.9.0.patch')), false)
  const patch = read(join(ROOT, 'patches', 'electron-chrome-extensions+4.10.0.patch'))
  const bundle = read(BUNDLE)
  const preload = read(PRELOAD)
  for (const text of [patch, bundle]) {
    assert.match(text, /registryValueOf\(/, 'the /ve default-value parser is missing')
    assert.match(text, /function readRegistryKey\(hive, path4, key\)/, 'the winreg hunk no longer follows the 4.10.0 path4 rename')
    assert.match(text, /\["\/ve"\]/, 'the default value is no longer read with /ve')
    assert.match(text, /WOW6432Node/, 'the 32-bit registry view the patch restores is missing')
    assert.match(text, /resolve\(registryValueOf\(output, key\)\)/, 'registry output is not parsed by registryValueOf')
  }
  assert.match(preload, /\(this\.callbacks \?\?= new Set\(\)\)\.add\(callback\)/, 'the preload listener patch is missing')
})
