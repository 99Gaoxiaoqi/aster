// JSDoc blocks that document nothing.
//
// A `/** ... */` block whose **immediately following line** is another `/**` has lost its owner: either the
// thing it described moved away, or another declaration was inserted between the two. Both happened during
// the `src/agent/index.ts` session moves, and the surviving text reads as if it describes the wrong
// function - the worst kind of comment, because it is confidently wrong.
//
// "Immediately following" is literal: a blank line in between means the first block is not reported. That
// is deliberate, not an oversight - skipping blanks would raise today's count from 54 to 98, and the extra
// 44 are module-level blocks sitting above the first real declaration, which are not orphans. 30 of them
// start on line 1 (src/main/browser-identity.ts:1 is the shape) and 14 have a few lines of module preamble
// first (src/renderer/src/settings.tsx:35, command-palette.tsx:17). The narrow rule is the one that stays right;
// the wide one invents work.
//
//   node scripts/comment-orphans.mjs [root]                  # list them; exit 1 when any exist
//   node scripts/comment-orphans.mjs --compare <base> <cand> # what changed between two trees
//
// This is a **reading, not a gate**. The tree carries 54 of these today (scripts/check-tokens.mjs alone has
// 447 lines of block comments), so wiring it into the suite as a must-be-green check would report red on a
// correct tree forever, and a check that cannot be green gets deleted rather than fixed. Run it, read the
// number, fix what the number names. It leaves the "must be green" set only after the count is zero.
//
// Green means one thing: **this shape is absent**. It does not mean every comment owns its declaration.
// The rule is deliberately narrow - it reports two documentation blocks with nothing between them, and
// never guesses whether a comment "matches" the declaration under it. A comment sitting above the wrong
// function with a blank line in between is outside what this can see; that is a review question, and
// reading "no output" as "all comments are attributed" is how a reading turns into a false clearance.
//
// ## Why each line carries a fingerprint
//
// The first version printed `file:line` and a total. A total cannot tell "fixed one, broke another" from
// "nothing changed", and a line number cannot tell "the block moved down ten lines" from "this block is
// gone and a new one appeared" - and moving code is what this repository does all day. So every entry now
// carries the *body text* of its block, cleaned in a fixed order and cut at 60 characters:
//
//   drop the `/**` and `*/` delimiters -> drop leading indentation -> drop a leading `*` -> join the lines
//   with spaces -> collapse runs of whitespace -> trim -> keep the first 60 characters
//
// The order is part of the definition. Cutting first would spend all 60 characters on `* ` prefixes, and
// taking only the opening line would make every fingerprint identical - both are silent failures, so the
// tests assert that the fingerprints are neither constant nor line-dependent.
//
// The 60-character window has a consequence for the comparison: **an edit to a block shows up only when it
// lands inside those first 60 characters.** Rewording the tail of a long comment produces no diff at all.
// That is not a defect to paper over - it is measured, and shortening the window or lengthening it moves
// this boundary - so the comparison is documented as "the first 60 characters changed", never as "the
// comment changed".
//
// A fingerprint is not unique in principle (two blocks in one file can open with the same words), so each
// entry also carries `#n`, the position among same-file entries with that fingerprint, numbered in line
// order. In today's tree every `#n` is `#1`; the suffix is insurance, not a patch.
//
// ## Comparing two trees
//
// `--compare` takes the two trees on the command line at the moment of use; it stores nothing, so there is
// no baseline file to go stale. Entries are matched on `file + fingerprint` (never on the line number), and
// the output is one `-` line per vanished entry, one `+` line per new one, then `NET +n -m`.
//
// Exit codes, and the split matters more than the counts:
//
//   0  the comparison ran and found no new entries
//   1  the comparison ran and the new entries outnumber the vanished ones (net growth)
//
// One case is *not* a false green and must be read correctly: two paths holding byte-identical trees (the
// same commit exported twice) produce no diff and exit 0. That is the truth - relative to that content,
// nothing was added - and it is why exit 0 means "this comparison found no net growth", not "someone
// edited something". If the caller wanted to prove that an edit happened, an empty diff is the wrong
// evidence to ask for.
//   2  **the reading is not trustworthy**: a tree is missing or unreadable, a tree contains no source
//      files at all, or both arguments resolve to the same directory. Every one of those would otherwise
//      produce an empty diff - a green that means "I read nothing", not "nothing changed".
import fs from 'node:fs'
import path from 'node:path'

const args = process.argv.slice(2)
const compareAt = args.indexOf('--compare')
const comparing = compareAt !== -1
const roots = comparing ? args.slice(compareAt + 1) : args

// A flag this script does not know must not be read as a tree: '--compare A' with a typo would then scan
// nothing and exit 0. Anything starting with a dash that is not --compare is a usage error.
for (const arg of roots) {
  if (arg.startsWith('-')) {
    console.error(`comment-orphans: unknown option ${arg}`)
    console.error('usage: comment-orphans.mjs [root] | comment-orphans.mjs --compare <base> <cand>')
    process.exit(2)
  }
}

const fail = (message) => {
  console.error(`comment-orphans: ${message}`)
  process.exit(2)
}

const walk = (dir, out = []) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(ts|tsx|mjs|cjs)$/.test(full)) out.push(full)
  }
  return out
}

// Cleaning order is fixed by the header above; reordering these steps changes every fingerprint.
const fingerprintOf = (lines, start, end) => {
  const body = lines.slice(start, end + 1).join('\n')
  return body
    .replace(/^\s*\/\*\*/, '')
    .replace(/\*\/\s*$/, '')
    .split('\n')
    .map((line) => line.replace(/^\s*\*?/, ''))
    .join(' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 60)
}

const dirs = ['src', 'tests', 'scripts']

const scan = (root) => {
  if (!fs.existsSync(root) || !fs.statSync(root).isDirectory()) fail(`${root} is not a directory`)
  const files = dirs
    .map((dir) => path.join(root, dir))
    .filter((dir) => fs.existsSync(dir))
    .flatMap((dir) => walk(dir))
  if (files.length === 0) fail(`${root} contains no source files under ${dirs.join('/')} - nothing was read`)

  const found = []
  for (const file of files) {
    const lines = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').split('\n')
    for (let i = 0; i < lines.length; i++) {
      if (!/^\s*\/\*\*/.test(lines[i])) continue
      let end = i
      while (end < lines.length && !/\*\//.test(lines[end])) end++
      const next = end + 1
      if (next < lines.length && /^\s*\/\*\*/.test(lines[next])) {
        found.push({
          file: path.relative(root, file).split(path.sep).join('/'),
          line: i + 1,
          print: fingerprintOf(lines, i, end),
          dir: dirs.indexOf(path.relative(root, file).split(path.sep)[0])
        })
      }
    }
  }

  // Ordered by directory (`src`, `tests`, `scripts`) and then by path and line, so two runs give one
  // output. The directory first keeps the order the first version printed: adoption shows the two new
  // columns and nothing else.
  found.sort((a, b) =>
    a.dir !== b.dir ? a.dir - b.dir : a.file === b.file ? a.line - b.line : a.file < b.file ? -1 : 1
  )

  const seen = new Map()
  for (const entry of found) {
    const key = `${entry.file}\u0000${entry.print}`
    const nth = (seen.get(key) ?? 0) + 1
    seen.set(key, nth)
    entry.nth = nth
  }
  return { found, distinct: seen.size, files: files.length }
}

if (comparing) {
  const [baseArg, candArg] = roots
  if (!baseArg || !candArg) fail('--compare needs two trees')
  const real = (p) => {
    const resolved = path.resolve(p)
    // realpath, not resolve: a junction is a different path to the same tree, and comparing a tree with
    // itself through a link is how a green gets printed that read nothing.
    try {
      return (fs.realpathSync.native ?? fs.realpathSync)(resolved).toLowerCase()
    } catch {
      return resolved.toLowerCase()
    }
  }
  const base = real(baseArg)
  const cand = real(candArg)
  if (base === cand) fail('--compare was given the same tree twice: comparing a tree with itself proves nothing')

  const before = scan(base)
  const after = scan(cand)
  // Counts, not sets: two identical blocks in one file are two entries, and removing one of them is a change.
  const tally = (entries) => {
    const map = new Map()
    for (const entry of entries) {
      const key = `${entry.file}\t${entry.print}`
      map.set(key, (map.get(key) ?? 0) + 1)
    }
    return map
  }
  const old = tally(before.found)
  const next = tally(after.found)
  const removed = []
  const added = []
  for (const [key, count] of old) {
    for (let i = 0; i < count - (next.get(key) ?? 0); i += 1) removed.push(key)
  }
  for (const [key, count] of next) {
    for (let i = 0; i < count - (old.get(key) ?? 0); i += 1) added.push(key)
  }
  removed.sort()
  added.sort()
  for (const key of removed) console.log(`-\t${key}`)
  for (const key of added) console.log(`+\t${key}`)
  console.log(`NET +${added.length} -${removed.length}`)
  console.log(`SCANNED base ${before.files} · cand ${after.files}`)
  process.exitCode = added.length > removed.length ? 1 : 0
} else {
  const root = path.resolve(roots[0] ?? process.cwd())
  const { found, distinct } = scan(root)
  for (const entry of found) console.log(`${entry.file}:${entry.line}\t#${entry.nth}\t${entry.print}`)
  console.log(`TOTAL ${found.length}`)
  // A fingerprint that works keeps this equal to TOTAL except where one file repeats itself. A constant
  // fingerprint (the `/**`-line bug) would collapse it to the number of affected files.
  console.log(`DISTINCT ${distinct}`)
  process.exitCode = found.length === 0 ? 0 : 1
}
