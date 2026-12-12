// JSDoc blocks that document nothing.
//
// A `/** ... */` block whose next non-blank line is another `/**` has lost its owner: either the thing it
// described moved away, or another declaration was inserted between the two. Both happened during the
// `src/agent/index.ts` session moves, and the surviving text reads as if it describes the wrong function -
// the worst kind of comment, because it is confidently wrong.
//
//   node scripts/comment-orphans.mjs [root]    # list them; exit 1 when any exist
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
// A fingerprint is not unique in principle (two blocks in one file can open with the same words), so each
// entry also carries `#n`, the position among same-file entries with that fingerprint, numbered in line
// order. In today's tree every `#n` is `#1`; the suffix is insurance, not a patch.
//
// One consequence to know before reading the output: **rewording a block that has no owner shows up as a
// new entry**, not as a change. That is correct - touching it should make someone look - but a reader who
// does not expect it will file it as noise.
import fs from 'node:fs'
import path from 'node:path'

const root = path.resolve(process.argv[2] ?? process.cwd())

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
const files = dirs
  .map((dir) => path.join(root, dir))
  .filter((dir) => fs.existsSync(dir))
  .flatMap((dir) => walk(dir))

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

// Ordered by directory (`src`, `tests`, `scripts`) and then by path and line, so two runs give one output.
// The directory first keeps the order the first version printed: adoption shows the two new columns and
// nothing else.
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

for (const entry of found) console.log(`${entry.file}:${entry.line}\t#${entry.nth}\t${entry.print}`)
console.log(`TOTAL ${found.length}`)
// A fingerprint that works keeps this equal to TOTAL except where one file repeats itself. A constant
// fingerprint (the `/**`-line bug) would collapse it to the number of affected files.
console.log(`DISTINCT ${seen.size}`)
process.exitCode = found.length === 0 ? 0 : 1
