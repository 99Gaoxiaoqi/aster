/**
 * Put the Electron we ship into `node_modules/electron/dist`.
 *
 * Why not the stock download: the six differences that matter for a sign-in page living in C++ (the user agent
 * from Chromium's own `GetUserAgent`, the brand list in the header and in `navigator.userAgentData`, one
 * language list, a native `window.chrome`) cannot be reproduced from JavaScript. Our laundering gets the values
 * right and Google still refuses it, which is the finding that started this: the values agree, the source does
 * not. `jackwener/electron` builds those into the binary, so the app stops patching and starts being one thing.
 *
 * What this script is careful about:
 *
 *   It pins a SHA256 and verifies the archive before touching `node_modules`. A browser runtime that arrived
 *   from somewhere else is not something to discover later.
 *
 *   It keeps the archive in `vendor/` so a second run is offline, and it re-extracts every time - a dist
 *   half-replaced by an interrupted run is worse than either version.
 *
 *   It refuses to claim success without reading the binary back: `electron.exe`'s file version has to match the
 *   release the checksum belongs to.
 *
 * Usage: node scripts/fetch-runtime.mjs [--check]
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/**
 * The runtime, by release and checksum. Both are from the release's own SHA256SUMS, and both are here so a
 * change is a reviewable diff rather than a download that happened to succeed.
 */
const RUNTIME = {
  release: 'v45.3.0-kaze.2',
  asset: 'electron-v45.3.0-win32-x64.zip',
  sha256: '4311b1a073ccc650fe9ee414c1ea1220ee240e2802ee43e14f08d7cf26384d0e',
  version: '45.3.0'
}

const CACHE = path.join(ROOT, 'vendor', RUNTIME.asset)
const DIST = path.join(ROOT, 'node_modules', 'electron', 'dist')
const CHECK_ONLY = process.argv.includes('--check')

const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex')

const installed = (() => {
  const exe = path.join(DIST, 'electron.exe')
  if (!existsSync(exe)) return ''
  try {
    return execFileSync(
      'powershell',
      ['-NoProfile', '-Command', `(Get-Item '${exe.replace(/'/g, "''")}').VersionInfo.ProductVersion`],
      { encoding: 'utf8' }
    ).trim()
  } catch {
    return ''
  }
})()

if (CHECK_ONLY) {
  console.log(`runtime in node_modules: ${installed === '' ? 'missing' : installed}`)
  console.log(`wanted:                  ${RUNTIME.version} (${RUNTIME.release})`)
  process.exit(installed === RUNTIME.version ? 0 : 1)
}

if (!existsSync(CACHE)) {
  mkdirSync(path.dirname(CACHE), { recursive: true })
  const url = `https://github.com/jackwener/electron/releases/download/${RUNTIME.release}/${RUNTIME.asset}`
  console.log(`downloading ${url}`)
  execFileSync('powershell', [
    '-NoProfile',
    '-Command',
    `$ProgressPreference='SilentlyContinue'; Invoke-WebRequest -Uri '${url}' -OutFile '${CACHE.replace(/'/g, "''")}' -TimeoutSec 900`
  ])
}

const archiveBytes = statSync(CACHE).size
const digest = sha256(CACHE)
if (digest !== RUNTIME.sha256) {
  console.error(`refusing to install: ${RUNTIME.asset} is not the archive this script pins`)
  console.error(`  expected ${RUNTIME.sha256}`)
  console.error(`  got      ${digest}`)
  process.exit(1)
}
console.log(`ok   archive      [${(archiveBytes / 1048576).toFixed(1)} MB, ${digest.slice(0, 16)}…]`)

// Extracted fresh: a half-replaced dist is worse than either version, and `Expand-Archive -Force` does not
// remove files the archive does not contain.
rmSync(DIST, { recursive: true, force: true })
mkdirSync(DIST, { recursive: true })
execFileSync('powershell', [
  '-NoProfile',
  '-Command',
  `Expand-Archive -Path '${CACHE.replace(/'/g, "''")}' -DestinationPath '${DIST.replace(/'/g, "''")}' -Force`
])

// The npm package looks this file up to answer `require('electron')`; without it the module reports no path.
copyFileSync(path.join(DIST, 'electron.exe'), path.join(ROOT, 'node_modules', 'electron', 'dist', 'electron.exe'))

const after = (() => {
  try {
    return execFileSync(
      'powershell',
      ['-NoProfile', '-Command', `(Get-Item '${path.join(DIST, 'electron.exe').replace(/'/g, "''")}').VersionInfo.ProductVersion`],
      { encoding: 'utf8' }
    ).trim()
  } catch {
    return ''
  }
})()

console.log(`ok   dist         [${path.relative(ROOT, DIST)}]`)
console.log(`ok   binary       [${after === '' ? 'unreadable' : after}]`)
if (after !== RUNTIME.version) {
  console.error(`the binary does not report ${RUNTIME.version}, so this did not install what it says it did`)
  process.exit(1)
}
