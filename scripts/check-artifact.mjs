#!/usr/bin/env node
/**
 * Whether a packaged app.asar is the build it claims to be.
 *
 * The command this replaces was a line to paste into a terminal, and it failed three different ways in one
 * evening: it wrote its output into the current directory without saying so, it was written in a syntax the
 * local shell does not accept, and - after being copied by hand - it lost the one flag that made its
 * decoding correct, so a string that was present read as absent. All three share a shape: the reading was
 * produced somewhere other than where it was checked.
 *
 * So this reads the archive in one process, decodes it once, and prints the numbers it used. The four lines
 * it prints are the whole answer; nothing about them depends on a shell, a locale, or a paste buffer.
 *
 * Usage:
 *   node scripts/check-artifact.mjs <app.asar> <expected-version> <present-string> <absent-string>
 *
 * Exit code is 0 only when all four checks pass.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const INNER = 'out\\main\\index.js' // backslashes: that is how the archive stores paths
// A Windows absolute path is not a valid ESM specifier; it has to be a file: URL. Getting this wrong threw
// ERR_UNSUPPORTED_ESM_URL_SCHEME on the first run, which is why this line exists rather than `import(path)`.
const asar = await import(pathToFileURL(path.join(ROOT, 'node_modules', '@electron', 'asar', 'lib', 'asar.js')).href)

const [archivePath, expectedVersion, present, absent] = process.argv.slice(2)
if (!archivePath || !expectedVersion || !present || !absent) {
  console.error('usage: node scripts/check-artifact.mjs <app.asar> <expected-version> <present-string> <absent-string>')
  process.exit(2)
}

const results = []
const check = (label, ok, detail) => {
  results.push(ok)
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${label.padEnd(14)} [${detail}]`)
}

let pkg
let main
try {
  pkg = JSON.parse(asar.extractFile(archivePath, 'package.json').toString('utf8'))
  main = asar.extractFile(archivePath, INNER)
} catch (error) {
  check('archive', false, `${archivePath}: ${error instanceof Error ? error.message : String(error)}`)
  process.exit(1)
}

const text = main.toString('utf8')

// The size of the decoding is printed because a wrong decoder does not throw: it returns fewer characters.
// If `chars` is far below `bytes`, the string probes below are meaningless even when they look plausible.
console.log(`     decoding       [${main.length} bytes -> ${text.length} chars]`)

check('version', pkg.version === expectedVersion, `${pkg.version} == ${expectedVersion}`)

// A mismatch has two different meanings and they lead to different next steps: the archive is not the
// build it should be, or the archive is simply older than the tree. Only the second is normal - the
// repository moves on with documentation and script commits that never produce a package - so the
// distinction is printed rather than left to whoever reads the FAIL line.
let treeVersion = ''
try {
  treeVersion = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version
} catch {
  treeVersion = ''
}
if (treeVersion !== '' && treeVersion !== pkg.version) {
  console.log(`     note           [the tree is ${treeVersion}, this archive is ${pkg.version} - a stale install is not a bad build]`)
}
check('present string', text.includes(present), present)
check('absent string', !text.includes(absent), `${absent} -> ${text.includes(absent) ? 'exists' : 'missing'}`)

/**
 * The self test is the part that decides whether the other three mean anything.
 *
 * A decoder that mangles non-ASCII still answers `true` for an ASCII probe, so a self test built on ASCII
 * would pass in exactly the case it exists to catch. Instead this compares two independent readings of the
 * same bytes: a byte search on the raw archive member, and a string search after decoding. If they
 * disagree, the decoding is wrong and every line above is suspect - not the artefact.
 */
const byteSearch = (needle) => main.includes(Buffer.from(needle, 'utf8'))
const agreement = (needle) => byteSearch(needle) === text.includes(needle)
const selfTest = agreement(present) && agreement(absent) && text.length > 0
check(
  'self test',
  selfTest,
  agreement(present) && agreement(absent)
    ? 'bytes and text agree on both probes'
    : `bytes/text disagree (present ${byteSearch(present)}/${text.includes(present)}, absent ${byteSearch(absent)}/${text.includes(absent)})`,
)

process.exit(results.every(Boolean) ? 0 : 1)
