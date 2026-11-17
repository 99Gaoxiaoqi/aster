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
 * Usage: node scripts/record-build.mjs [version]
 */
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BUNDLE = path.join(ROOT, 'out', 'main', 'index.js')
const pkg = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8'))
const version = process.argv[2] ?? pkg.version

const git = (...args) => {
  try {
    return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim()
  } catch {
    return ''
  }
}

const oid = git('rev-parse', 'HEAD')
// `--points-at` answers "is this commit a tag" without walking history: a version bump commits after the tag
// would otherwise report the previous release's name and look authoritative while being wrong.
const tags = git('tag', '--points-at', 'HEAD')
const dirty = git('status', '--porcelain') !== ''

let bundleSha256 = ''
try {
  bundleSha256 = createHash('sha256').update(readFileSync(BUNDLE)).digest('hex')
} catch (error) {
  console.error(`cannot hash ${BUNDLE}: ${error instanceof Error ? error.message : String(error)}`)
  console.error('run this after `electron-vite build`')
  process.exit(1)
}

const record = {
  version,
  oid,
  tags: tags === '' ? [] : tags.split('\n'),
  dirty,
  outMainSha256: bundleSha256,
  builtAt: new Date().toISOString()
}

const target = path.join(ROOT, 'release', `${version}.build.json`)
writeFileSync(target, `${JSON.stringify(record, null, 2)}\n`)

console.log(`ok   build record   [${path.relative(ROOT, target)}]`)
console.log(`     version       [${version}]`)
console.log(`     tree          [${oid.slice(0, 7)}${dirty ? ' + uncommitted changes' : ''}]`)
console.log(`     tags          [${record.tags.join(' ') || 'none'}]`)
console.log(`     out/main sha  [${bundleSha256.slice(0, 16)}…]`)
if (dirty) {
  console.log('')
  console.log('warning: the tree had uncommitted changes, so this package is NOT any tag. The record says so;')
  console.log('         do not present it as a release build.')
}
