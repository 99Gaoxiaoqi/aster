/**
 * A reading of the tree, with its coordinates.
 *
 * Two readings taken a minute apart can differ without either being wrong: the worktree is shared, and other lanes
 * are writing to it. `@ <sha>+dirty(N)` says how many entries there were, which is not enough to tell "the same 11
 * files at a later moment" from "someone added a twelfth" - and without that, two honest readings look like a
 * disagreement.
 *
 * So this prints the timestamp, the HEAD, the entry count, and the entries themselves. It answers "what was true
 * when I measured", not "what is true now", and it cannot be mistaken for a property of the branch.
 *
 * The repository is found from this file's own location, not from the caller's cwd: a reading script that uses
 * `process.cwd()` quietly measures whichever repository (or empty directory) it happened to be started from, which
 * is the opposite of a reading. And when git is missing or fails, `execFileSync` throws and the process exits
 * non-zero - there is no confident-but-empty output such as `@ undefined+dirty(0)`. Both properties were measured:
 * run from `%TEMP%` it still reports this repository, and with git removed from PATH it exits 1 with `git ENOENT`.
 *
 * One self-referential detail: while this file is untracked it counts itself in `dirty(N)` (as `??
 * scripts/tree-reading.mjs`). That is the honest answer - it is part of the worktree - but it means a reading taken
 * just before and just after committing it differ by one for a reason that has nothing to do with the work.
 *
 * Usage: node scripts/tree-reading.mjs [--quiet]
 */
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { dirname, join } from 'node:path'

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..')

const git = (...args) => execFileSync('git', args, { cwd: repoRoot, encoding: 'utf8' }).trim()

const head = git('rev-parse', '--short', 'HEAD')
const status = git('status', '--porcelain')
const entries = status === '' ? [] : status.split('\n').filter((line) => line.trim() !== '')
const now = new Date().toISOString()

const quiet = process.argv.includes('--quiet')
const split = process.argv.includes('--split')

console.log(`@ ${head}${entries.length === 0 ? '' : `+dirty(${entries.length})`} · ${now}`)
if (!quiet && entries.length > 0) {
  // The point of the list is that a later reading can be compared with this one entry by entry.
  for (const entry of entries) console.log(`  ${entry}`)
}
if (split) {
  // Two columns, because they answer two different questions. A tracked file that differs from HEAD is what makes
  // "the working tree is not the tag" true; an untracked file (a conversion script somebody plans to delete, a test
  // file not yet added) is real but does not change any byte that a tag contains. Counting them as one number makes
  // "the tree is dirty" look the same in both cases, and the two need different actions.
  const tracked = entries.filter((entry) => !entry.startsWith('??')).length
  const untracked = entries.length - tracked
  console.log(`  tracked-modified ${tracked} · untracked ${untracked}`)
}
