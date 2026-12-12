// JSDoc blocks that document nothing.
//
// A `/** ... */` block whose next non-blank line is another `/**` has lost its owner: either the thing it
// described moved away, or another declaration was inserted between the two. Both happened during the
// `src/agent/index.ts` session moves, and the surviving text reads as if it describes the wrong function -
// the worst kind of comment, because it is confidently wrong.
//
//   node scripts/comment-orphans.mjs          # list them; exit 1 when any exist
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
import fs from 'node:fs'
import path from 'node:path'

const walk = (dir, out = []) => {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isSymbolicLink()) continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) walk(full, out)
    else if (/\.(ts|tsx|mjs|cjs)$/.test(full)) out.push(full)
  }
  return out
}

const files = ['src', 'tests', 'scripts'].filter((dir) => fs.existsSync(dir)).flatMap((dir) => walk(dir))
const found = []
for (const file of files) {
  const lines = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n').split('\n')
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*\/\*\*/.test(lines[i])) continue
    let end = i
    while (end < lines.length && !/\*\//.test(lines[end])) end++
    const next = end + 1
    if (next < lines.length && /^\s*\/\*\*/.test(lines[next])) found.push(`${file.split(path.sep).join('/')}:${i + 1}`)
  }
}
for (const where of found) console.log(where)
console.log(`TOTAL ${found.length}`)
process.exitCode = found.length === 0 ? 0 : 1