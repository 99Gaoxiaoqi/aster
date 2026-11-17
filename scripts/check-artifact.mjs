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

const args = process.argv.slice(2)
const [archivePath, expectedVersion, present, absent] = args
const hashFlag = args.indexOf('--hash')
const reference = hashFlag >= 0 ? args[hashFlag + 1] : ''

// Two ways to answer "is this the code from that tree", and they answer it at different strengths:
//
//   --hash <file>   compare the archive member with a file we built. Byte equality, so encoding, minification
//                   and tree shaking are all already decided by whoever produced both sides. This is the
//                   strong answer, and it is available whenever the build output is still around.
//   two strings     one that must be present and one that must be absent. This is the weak answer: a marker
//                   can be tree-shaken away, renamed, or inlined, so a miss proves the string is missing and
//                   nothing else. It exists for the case where the build output is gone.
if (!archivePath || !expectedVersion || (reference === '' && (!present || !absent))) {
  console.error('usage: node scripts/check-artifact.mjs <app.asar> <expected-version> [<present-string> <absent-string> | --hash <built-file>]')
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
if (reference !== '') {
  // Byte equality, not text: minification and tree shaking have already happened on both sides, so equal
  // bytes is the only claim that does not depend on how the bundle was built.
  const { createHash } = await import('node:crypto')
  const digest = (buffer) => createHash('sha256').update(buffer).digest('hex')
  const built = readFileSync(reference)
  check('content', digest(built) === digest(main), `${digest(main).slice(0, 12)} == ${digest(built).slice(0, 12)} (${built.length} bytes)`)
} else {
  check('present string', text.includes(present), present)
  check('absent string', !text.includes(absent), `${absent} -> ${text.includes(absent) ? 'exists' : 'missing'}`)
}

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

/**
 * The decoder is checked by round trip, not by a sample string.
 *
 * Re-encoding the decoded text must reproduce the original bytes exactly. That claim needs no assumption
 * about what the file contains: a sample string only proves the decoder handles that one string, and a
 * version number is not even in the bundle (it lives in package.json), which is how the first version of
 * this check managed to fail on a perfectly good archive.
 */
const roundTrip = Buffer.from(text, 'utf8').equals(main)

/**
 * A failed round trip means one of two things, and they must not be reported as the same red.
 *
 *   the decoder is broken   → in string mode this invalidates the probes, so it must fail
 *   the file is not UTF-8   → nothing is broken; bytes that are not valid UTF-8 become U+FFFD and cannot be
 *                             re-encoded. String probes simply do not apply to this member.
 *
 * In hash mode the comparison is on bytes, so a non-UTF-8 member is not a problem at all: the decode is only
 * used to print size. Reporting it as a failed check there would be a false alarm about an archive that is
 * byte-identical to the build.
 */
if (reference !== '' && !roundTrip) {
  console.log('     note           [the member is not valid UTF-8; content was compared as bytes, so this does not matter here]')
}
const selfTest = reference !== '' ? text.length > 0 : roundTrip && agreement(present) && agreement(absent) && text.length > 0
const selfTestDetail =
  reference !== ''
    ? `round trip ${roundTrip ? 'ok' : 'BROKEN'} (${text.length} chars)`
    : agreement(present) && agreement(absent)
      ? 'bytes and text agree on both probes'
      : `bytes/text disagree (present ${byteSearch(present)}/${text.includes(present)}, absent ${byteSearch(absent)}/${text.includes(absent)})`
check('self test', selfTest, selfTestDetail)

process.exit(results.every(Boolean) ? 0 : 1)
