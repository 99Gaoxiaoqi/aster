#!/usr/bin/env node
/**
 * Which source modules no test mentions.
 *
 * A report, not a gate. The repository already has gates that can be red for a reason (`unwired-modules`,
 * `tag-freshness`); a coverage count is not one of them, because "a test mentions this file" and "this file
 * is tested" are different claims and only the second matters. What this prints is the first, so a person
 * can look at the files that have *no* mention at all - that list is short enough to be read, and it is the
 * one that grows silently.
 *
 * Two deliberate choices in how a mention is counted:
 *
 *   By import, not by name. A file counts as mentioned only when a test imports its module path: a test that
 *   happens to mention "zoom" in a string is not testing `zoom.ts`.
 *
 *   Test-only helpers count as sources and will show as untested. That is correct here: the report's job is
 *   to show what nothing exercises, and hiding helper files would be the report deciding what matters.
 *
 * Usage: node scripts/coverage-table.mjs [--json]
 */
import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'

const ROOT = process.cwd()
const SRC = 'src'
const TESTS = 'tests'

const walk = (dir) => {
  const absolute = path.join(ROOT, dir)
  return readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name)
    if (entry.isDirectory()) return walk(rel)
    return /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [rel] : []
  })
}

/** `src/main/zoom.ts` -> `zoom`, the stem a test's import path has to contain. */
const stemOf = (file) => path.posix.basename(file).replace(/\.(ts|tsx)$/, '')

const sources = walk(SRC)
const testFiles = walk(TESTS)
const testText = testFiles.map((file) => ({
  file,
  text: readFileSync(path.join(ROOT, file), 'utf8')
}))

/**
 * A module is mentioned when some test's import statements name it.
 *
 * Anchored on `from '...'` so a substring inside prose does not count. The trailing boundary keeps
 * `zoom-store` from being credited to an import of `zoom`.
 */
const mentionedBy = (file) => {
  const stem = stemOf(file)
  const pattern = new RegExp(`from\\s+['"][^'"]*\\/${stem.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\.js)?['"]`)
  return testText.filter((test) => pattern.test(test.text)).map((test) => test.file)
}

const rows = sources
  .map((file) => ({ file, tests: mentionedBy(file) }))
  .map((row) => ({ ...row, tested: row.tests.length > 0 }))
  .sort((a, b) => (a.tested === b.tested ? a.file.localeCompare(b.file) : a.tested ? 1 : -1))

/**
 * The commit this reading belongs to, and whether the tree it was taken on is that commit.
 *
 * Every count in this report is a property of one tree, and the tree changes while people read the number -
 * the plain-module total went from 8 to 7 within an hour tonight because somebody added a test. Asking a
 * person to append "as of <sha>" does not work: that sentence expires the same way, and it is the first
 * thing forgotten. So the reading carries its own commit.
 *
 * It also has to say when the tree is *not* that commit. A reading taken with an uncommitted test file is a
 * real reading of a tree that does not exist in history - printing only the sha would attribute it to the
 * last commit and make it look reproducible when it is not.
 */
const headOf = () => {
  try {
    const sha = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()
    // 不要加 `--untracked-files=no`: 本脚本枚举的是文件系统，未跟踪的源文件照样进 sources.length.
    // 若不计入 dirty, 输出会声称“属于 HEAD”而分母包含 HEAD 里没有的文件 - 同一行自相矛盾.
    // (实测: 排除未跟踪时打印 @ <sha> 与 100 个模块, 而那个 100 里有 HEAD 没有的文件.)
    const dirty = execFileSync('git', ['status', '--porcelain'], { encoding: 'utf8' }).trim()
    if (dirty === '') return sha
    // This counts porcelain *lines*, not files. An untracked directory is one line for everything under it,
    // and a rename is one line for both sides - so the number says "how many entries git reported", which is
    // what decides whether the tree is HEAD. Reading it as a file count would make it mean something else.
    const changes = dirty.split('\n').length
    return `${sha}+dirty(${changes})`
  } catch {
    return 'no-git'
  }
}

if (process.argv.includes('--json')) {
  process.stdout.write(`${JSON.stringify({ head: headOf(), sources: sources.length, tests: testFiles.length, rows }, null, 2)}\n`)
} else {
  const untested = rows.filter((row) => !row.tested)
  console.log(`@ ${headOf()}`)
  console.log(`${sources.length} source modules, ${testFiles.length} test files, ${untested.length} with no importing test\n`)
  console.log('NO IMPORTING TEST')
  for (const row of untested) console.log(`  ${row.file}`)
  console.log('\nTESTED (how many test files import it)')
  for (const row of rows.filter((item) => item.tested)) {
    console.log(`  ${String(row.tests.length).padStart(2)}  ${row.file}`)
  }
  // The exit code is 0 on purpose: this is a reading, and a number that turns a build red for being large
  // makes people shrink the number instead of the gap.
  console.log('\nThis counts imports, not assertions: a file can be imported and still have nothing checked.')
  console.log(
    'Entry points (index.ts, preload) and React components cannot be imported by a node test at all; they are\n' +
      'expected here. The rows worth reading are the plain modules - a store or a rule file with no importing test.'
  )
}
