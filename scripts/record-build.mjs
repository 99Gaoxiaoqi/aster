/**
 * Write down which tree this build came from.
 *
 * The gap this closes is narrow and real: after `dist:win` there is a `release\*.exe`, and nothing anywhere
 * says which commit produced it. `check-artifact.mjs --hash` can prove the installer contains a particular
 * `out\main\index.js`; without this file, "a particular" is as far as it gets.
 *
 * What this is: a record. `git rev-parse HEAD` at build time, the tag it points at if any, and the sha256 of
 * the bundle that was just packaged. Someone can later re-hash the archive and compare.
 *
 * What this is not: proof that the source is right. It records where the build read from, and a dirty tree
 * records the commit it was based on - not the edits that were sitting on top. `dirty: true` is printed for
 * that reason, and the caller has to decide what a dirty build is worth.
 *
 * Reproducibility is not claimed either: building the same tree twice on this machine will probably produce
 * the same bundle, but nothing here establishes that, and across machines it certainly does not hold.
 *
 * ## The guard
 *
 * The first version of this script wrote a record for 0.32.8 while the bundle it hashed was the 0.32.4 build,
 * forty-eight minutes old. Nobody had built 0.32.8 - the version had only been bumped. A provenance file that
 * describes an event which did not happen is worse than no file, because the next person cites it.
 *
 * So the record is refused unless the build output agrees that a build just happened:
 *
 *   primary   `release\win-unpacked\resources\app.asar` carries the version electron-builder produced. Content
 *             binding, no time assumption: if that says 0.32.4 and we are recording 0.33.0, no build happened.
 *   fallback  with no unpacked build around, `out\main\index.js` must be recent (STALE_MINUTES). Weaker - it
 *             can only catch "nothing has been built for a while" - but it needs no other artefact.
 *
 * Usage: node scripts/record-build.mjs [version]
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, statSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { judgeReleaseBinary, sha256File } from './lib/runtime-identity.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BUNDLE = path.join(ROOT, 'out', 'main', 'index.js')
const PACKAGED = path.join(ROOT, 'release', 'win-unpacked', 'resources', 'app.asar')
const RELEASE_BINARY = path.join(ROOT, 'release', 'win-unpacked', 'Aster.exe')
const STALE_MINUTES = 30

const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const version = process.argv[2] ?? pkg.version

const git = (...args) => {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}

let bundle
try {
  bundle = readFileSync(BUNDLE)
} catch (error) {
  console.error(`cannot hash ${BUNDLE}: ${error instanceof Error ? error.message : String(error)}`)
  console.error('run this after `electron-vite build`')
  process.exit(1)
}

// Primary guard: what electron-builder actually packaged.
let packagedVersion = ''
try {
  const asar = await import(
    pathToFileURL(path.join(ROOT, 'node_modules', '@electron', 'asar', 'lib', 'asar.js')).href
  )
  packagedVersion = JSON.parse(asar.extractFile(PACKAGED, 'package.json').toString('utf8')).version ?? ''
} catch {
  packagedVersion = ''
}

if (packagedVersion !== '') {
  if (packagedVersion !== version) {
    console.error(`refusing to record ${version}: the packaged build is ${packagedVersion}`)
    console.error(`  ${path.relative(ROOT, PACKAGED)}`)
    console.error('  a record must describe a build that just happened; run `npm run dist:win` first')
    process.exit(1)
  }
  const binaryHash = await sha256File(RELEASE_BINARY).catch(() => '')
  const releaseVerdict = judgeReleaseBinary({ sha256: binaryHash })
  if (!releaseVerdict.ok) {
    console.error(`refusing to record ${version}: ${releaseVerdict.message}`)
    console.error(`  ${path.relative(ROOT, RELEASE_BINARY)}`)
    console.error('  the packaged Aster.exe must be the pinned Kaze fork electron.exe')
    process.exit(1)
  }
  console.log(`ok   release      [${releaseVerdict.message}]`)
} else {
  // Fallback guard: no packaged build to read, so fall back to "was anything built recently".
  const ageMinutes = (Date.now() - statSync(BUNDLE).mtimeMs) / 60_000
  if (ageMinutes > STALE_MINUTES) {
    console.error(`refusing to record ${version}: the bundle is ${Math.round(ageMinutes)} minutes old`)
    console.error(`  ${path.relative(ROOT, BUNDLE)} (limit ${STALE_MINUTES} min, and no packaged build to check)`)
    console.error('  build first; a record written long after the build describes the wrong moment')
    process.exit(1)
  }
}

const oid = git('rev-parse', 'HEAD')
// `--points-at` answers "is this commit a tag" without walking history: a version bump commit after the tag
// would otherwise report the previous release's name and look authoritative while being wrong.
const tags = git('tag', '--points-at', 'HEAD')
const dirty = git('status', '--porcelain') !== ''

const record = {
  version,
  oid,
  tags: tags === '' ? [] : tags.split('\n'),
  dirty,
  outMainSha256: createHash('sha256').update(bundle).digest('hex'),
  builtAt: new Date().toISOString()
}

const target = path.join(ROOT, 'release', `${version}.build.json`)
writeFileSync(target, `${JSON.stringify(record, null, 2)}\n`)

console.log(`ok   build record   [${path.relative(ROOT, target)}]`)
console.log(`     version       [${version}]`)
console.log(`     tree          [${oid.slice(0, 7)}${dirty ? ' + uncommitted changes' : ''}]`)
console.log(`     tags          [${record.tags.join(' ') || 'none'}]`)
console.log(`     out/main sha  [${record.outMainSha256.slice(0, 16)}…]`)
console.log(`     guard         [${packagedVersion === '' ? 'bundle age' : `packaged ${packagedVersion}`}]`)
if (dirty) {
  console.log('')
  console.log('warning: the tree had uncommitted changes, so this package is NOT any tag. The record says so;')
  console.log('         do not present it as a release build.')
}
