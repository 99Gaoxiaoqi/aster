#!/usr/bin/env node
/**
 * What two lanes actually have in common, computed rather than recalled.
 *
 * The PM's parallel-lane permission ("these two touch different files, merge in either order") was given
 * from hand-collected file lists. Twice tonight those lists were wrong in the direction that makes a
 * permission look safe - a path written from memory, a scan that only knew two of the three ways a test
 * reads a file. A permission is a claim about a set, so the set has to be computed.
 *
 *   node scripts/pair-overlap.mjs <shaA> <shaB>            # table
 *   node scripts/pair-overlap.mjs <shaA> <shaB> --json     # the same numbers, for a test
 *   node scripts/pair-overlap.mjs <shaA> <shaB> --require-clean   # exit 1 if they share a file
 *
 * Each side's file set is **what that lane changed since the two lanes' merge base**, not since its own
 * recorded base and not `git diff A B`. The distinction is the whole point: with two different bases,
 * `git diff --name-only A B` answers "which files differ between the tips", which includes files only one
 * side ever touched in the opposite direction, and diffing a lane against the *other lane's* base folds
 * in everything main did in the meantime. Both read as numbers; neither is the intersection.
 *
 * No sha may be written into this file. The day one is, the tool stops being a reading and becomes a
 * wish: it would report the same "0 shared" for a tree nobody looked at.
 */
import { execFileSync } from 'node:child_process'

const run = (repo, args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8' })

const fail = (message) => {
  console.error(`pair-overlap: ${message}`)
  process.exit(2)
}

/** A revision, resolved to a commit - or a named failure, never an empty answer. */
const commitOf = (repo, rev) => {
  try {
    return run(repo, ['rev-parse', '--verify', '--quiet', `${rev}^{commit}`]).trim()
  } catch {
    return fail(`${rev} is not a commit in ${repo}`)
  }
}

const files = (repo, range) =>
  run(repo, ['diff', '--name-only', range])
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
    .sort()

/**
 * The one merge base, or a named refusal.
 *
 * A criss-cross history has several; picking the first one would silently describe a pair that has no
 * single answer, and the caller would take that description as fact.
 */
const mergeBaseOf = (repo, a, b) => {
  const bases = run(repo, ['merge-base', '--all', a, b])
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line !== '')
  if (bases.length === 0) fail(`${a} and ${b} have no common ancestor`)
  if (bases.length > 1) fail(`${a} and ${b} have ${bases.length} merge bases - this is not a pair, do not read a number off it`)
  return bases[0]
}

const mergeTreeOf = (repo, a, b) => {
  try {
    return run(repo, ['merge-tree', '--write-tree', a, b]).trim().split('\n')[0]
  } catch (error) {
    // A conflict is an answer, not a crash: the caller asked "can these merge", and the answer is no.
    const output = `${error.stdout ?? ''}${error.stderr ?? ''}`
    return { conflict: true, output: output.trim() }
  }
}

const pairOverlap = (repo, shaA, shaB) => {
  const a = commitOf(repo, shaA)
  const b = commitOf(repo, shaB)
  const base = mergeBaseOf(repo, a, b)
  const aFiles = files(repo, `${base}..${a}`)
  const bFiles = files(repo, `${base}..${b}`)
  const inBoth = new Set(bFiles)
  const shared = aFiles.filter((file) => inBoth.has(file))
  const tree = mergeTreeOf(repo, a, b)
  return {
    a,
    b,
    base,
    aFiles,
    bFiles,
    shared,
    // The count that decides whether one suite after two merges is safe.
    sharedCount: shared.length,
    mergeTree: typeof tree === 'string' ? tree : null,
    conflict: typeof tree === 'string' ? false : tree.conflict,
    conflictOutput: typeof tree === 'string' ? null : tree.output
  }
}

const main = () => {
  const args = process.argv.slice(2)
  const flags = new Set(args.filter((arg) => arg.startsWith('--')))
  const positional = args.filter((arg) => !arg.startsWith('--'))
  const repo = process.env.PAIR_OVERLAP_REPO ?? process.cwd()
  if (positional.length !== 2) fail('usage: node scripts/pair-overlap.mjs <shaA> <shaB> [--json] [--require-clean]')
  const [shaA, shaB] = positional
  const result = pairOverlap(repo, shaA, shaB)

  if (flags.has('--json')) {
    console.log(JSON.stringify(result, null, 2))
  } else {
    console.log(`${result.a.slice(0, 8)} vs ${result.b.slice(0, 8)} (base ${result.base.slice(0, 8)})`)
    console.log(`  A changed ${result.aFiles.length} file(s), B changed ${result.bFiles.length}, shared ${result.sharedCount}`)
    for (const file of result.shared) console.log(`  shared: ${file}`)
    console.log(`  merge-tree ${result.conflict ? 'CONFLICT' : result.mergeTree?.slice(0, 8)}`)
    if (result.conflict && result.conflictOutput) console.log(result.conflictOutput)
  }

  if (flags.has('--require-clean') && (result.sharedCount > 0 || result.conflict)) {
    console.error(`pair-overlap: not clean - ${result.sharedCount} shared file(s), ${result.conflict ? 'conflict' : 'no conflict'}`)
    process.exit(1)
  }
}

main()
