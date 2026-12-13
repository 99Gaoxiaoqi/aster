// Generates `src/main/MAP.md`: every `.ts` under `src/main`, grouped by directory, each with the first
// line of its header comment.
//
// Why generated rather than written: a hand-written map goes stale, and a stale map is worse than none -
// it tells the next reader that a structure still holds when it does not. This map cannot drift, because
// `tests/main-map.test.ts` regenerates it and fails when the result differs from the file on disk.
//
//   node scripts/gen-main-map.mjs            write src/main/MAP.md
//   node scripts/gen-main-map.mjs --check    exit 1 if the file on disk is not what this would write
//   node scripts/gen-main-map.mjs --json     print the counts, for a test to assert on
//
// Determinism is a requirement, not a nicety: `--check` compares bytes, so anything that varies between
// runs or between machines turns every run into a false failure. Three things therefore do not follow the
// environment:
//   * line endings - this writes LF whatever the platform is. The repository checks out CRLF, so reading
//     the file back raw would never match; the test normalises before comparing.
//   * order - `readdir` order is not a contract. Sorting is `.sort()`, which compares UTF-16 code units
//     and is reproducible; `localeCompare` is not, because it follows the machine's locale.
//   * the walker skips reparse points and never follows them. This repository has junctions, and a walker
//     that follows one escapes the tree it was asked to describe (2026-12-08: a `worktree remove` went
//     through a junction and deleted the main checkout's `node_modules`).
import fs from 'node:fs'
import path from 'node:path'

const ROOT_ARG = process.argv.find((arg) => arg.startsWith('--root='))
const REPO = ROOT_ARG ? path.resolve(ROOT_ARG.slice('--root='.length)) : process.cwd()
const MAIN = path.join(REPO, 'src', 'main')
const TARGET = path.join(MAIN, 'MAP.md')
const MODE = process.argv.includes('--check') ? 'check' : process.argv.includes('--json') ? 'json' : 'write'

// Files this map does not include, each with the reason. An exclusion without a reason is a silent skip,
// and the whole point of the list is that `scanned = mapped + excluded` can be checked by hand.
const walk = (dir, excluded) => {
  const files = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const full = path.join(dir, entry.name)
    const stat = fs.lstatSync(full)
    if (stat.isSymbolicLink()) {
      // Only `.ts` files are this map's subject; a junction to a directory would take the walk outside
      // the tree, so it is named rather than followed.
      excluded.push({ file: path.relative(REPO, full).split(path.sep).join('/'), reason: 'symlink or junction (not followed)' })
      continue
    }
    if (stat.isDirectory()) {
      files.push(...walk(full, excluded))
      continue
    }
    if (!entry.name.endsWith('.ts')) continue
    files.push(full)
  }
  return files
}

// The first sentence of the file's header comment, or null.
//
// Two things this has to get right, both found by reading the generated map rather than the source:
//   * a wrapped sentence. The first physical line of a header comment is not the same as its first
//     sentence - 50 of 280 files end that line mid-clause ("...sessions > blocks > visits > actions, and
//     the"). A map of half-sentences answers "what is this" with a fragment, so the lines are joined up to
//     the first sentence end.
//   * a triple-slash directive. `/// <reference lib="dom" />` sits above the real header in several files
//     and is not prose; taken as the header it gave `activity-recorder.ts` the responsibility
//     `<reference lib="dom" />`. Directives are skipped, not documented.
const headerLine = (text) => {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  let i = 0
  while (i < lines.length && (lines[i].trim() === '' || lines[i].trim().startsWith('///'))) i++
  if (i === lines.length) return null
  const first = lines[i].trim()
  if (first.startsWith('//')) return first.replace(/^\/\/+[ \t]*/, '').trim() || null
  if (!first.startsWith('/*')) return null
  const body = []
  let line = first.startsWith('/**') ? first.slice(3) : first.slice(2)
  for (;;) {
    const end = line.indexOf('*/')
    if (end !== -1) {
      body.push(line.slice(0, end))
      break
    }
    body.push(line)
    i++
    if (i >= lines.length) break
    line = lines[i]
  }
  let sentence = ''
  for (const raw of body) {
    const text = raw.replace(/^\s*\*?\s*/, '').trim()
    // A blank line inside the block starts a new paragraph: whatever came before it is what the file is.
    if (text === '') {
      if (sentence !== '') break
      continue
    }
    sentence = sentence === '' ? text : `${sentence} ${text}`
    // A sentence ends with `.`, `?`, `!` or their full-width forms: several headers are Chinese, and
    // testing only for ASCII punctuation joined their whole first sentence into nothing.
    if (/[.!?。！？]("|'|」|』|\))?$/.test(text)) break
  }
  return sentence === '' ? null : cap(sentence)
}

const CAP = 160
const cap = (sentence) => {
  if (sentence.length <= CAP) return sentence
  const cut = sentence.slice(0, CAP)
  const at = cut.lastIndexOf(' ')
  return `${(at > CAP / 2 ? cut.slice(0, at) : cut).trimEnd()}...`
}

const build = () => {
  const excluded = []
  const files = walk(MAIN, excluded)
  const entries = files.map((full) => {
    const relative = path.relative(MAIN, full).split(path.sep).join('/')
    return { relative, header: headerLine(fs.readFileSync(full, 'utf8')) }
  })

  const byDir = new Map()
  for (const entry of entries) {
    const dir = path.posix.dirname(entry.relative)
    const key = dir === '.' ? '' : dir
    if (!byDir.has(key)) byDir.set(key, [])
    byDir.get(key).push(entry)
  }
  // The repository root first, then directories in code-unit order. `''` would sort before everything
  // anyway; naming it explicitly keeps that from depending on the sort's treatment of the empty string.
  const dirs = [...byDir.keys()].sort((a, b) => (a === '' ? -1 : b === '' ? 1 : a < b ? -1 : a > b ? 1 : 0))

  const withoutHeader = entries.filter((entry) => entry.header === null)
  const lines = []
  lines.push('# The map of `src/main`')
  lines.push('')
  lines.push('Generated by `node scripts/gen-main-map.mjs`. Do not edit this file: `tests/main-map.test.ts`')
  lines.push('regenerates it and fails when the two differ. To change a line, change that file\'s header')
  lines.push('comment and regenerate.')
  lines.push('')
  lines.push(`**${entries.length}** files: **${entries.length - withoutHeader.length}** with a header comment,`)
  lines.push(`**${withoutHeader.length}** without (listed at the end). Excluded: **${excluded.length}**.`)
  lines.push('')
  for (const dir of dirs) {
    const group = byDir.get(dir).sort((a, b) => (a.relative < b.relative ? -1 : a.relative > b.relative ? 1 : 0))
    lines.push(`## \`${dir === '' ? 'src/main/' : `src/main/${dir}/`}\``)
    lines.push('')
    for (const entry of group) {
      const name = dir === '' ? entry.relative : entry.relative.slice(dir.length + 1)
      lines.push(`- \`${name}\` - ${entry.header === null ? '_(no header comment)_' : entry.header}`)
    }
    lines.push('')
  }
  lines.push(`## Files with no header comment (${withoutHeader.length})`)
  lines.push('')
  lines.push('The files whose purpose nobody has written down. This list is the point of the map: it turns')
  lines.push('"some of these files are unexplained" into a number that can only shrink by writing the comment.')
  lines.push('It is a to-do list, not a progress bar - it is at its longest the day it is first generated.')
  lines.push('')
  if (withoutHeader.length === 0) {
    lines.push('None.')
  } else {
    for (const entry of withoutHeader) lines.push(`- \`${entry.relative}\``)
  }
  lines.push('')
  lines.push(`## Excluded (${excluded.length})`)
  lines.push('')
  lines.push('Named rather than skipped silently, so that `mapped + excluded = everything found` can be')
  lines.push('checked by hand.')
  lines.push('')
  if (excluded.length === 0) {
    lines.push('None.')
  } else {
    for (const entry of excluded) lines.push(`- \`${entry.file}\` - ${entry.reason}`)
  }
  lines.push('')

  return {
    text: lines.join('\n'),
    total: entries.length,
    withoutHeader: withoutHeader.map((entry) => entry.relative),
    excluded
  }
}

const map = build()

if (MODE === 'json') {
  console.log(JSON.stringify({ total: map.total, withoutHeader: map.withoutHeader.length, excluded: map.excluded.length }))
} else if (MODE === 'check') {
  const existing = fs.existsSync(TARGET) ? fs.readFileSync(TARGET, 'utf8').replace(/\r\n/g, '\n') : null
  if (existing === null) {
    console.error(`gen-main-map: ${path.relative(REPO, TARGET)} does not exist - run without --check to generate it`)
    process.exitCode = 1
  } else if (existing !== map.text) {
    const a = existing.split('\n')
    const b = map.text.split('\n')
    let at = 0
    while (at < a.length && at < b.length && a[at] === b[at]) at++
    console.error(`gen-main-map: ${path.relative(REPO, TARGET)} is out of date at line ${at + 1}`)
    console.error(`  on disk:   ${JSON.stringify(a[at] ?? '(end of file)')}`)
    console.error(`  generated: ${JSON.stringify(b[at] ?? '(end of file)')}`)
    console.error('  run `node scripts/gen-main-map.mjs` and commit the result')
    process.exitCode = 1
  } else {
    console.log(`gen-main-map: up to date (${map.total} files, ${map.withoutHeader.length} without a header)`)
  }
} else {
  fs.writeFileSync(TARGET, map.text, 'utf8')
  console.log(`gen-main-map: wrote ${path.relative(REPO, TARGET)} (${map.total} files, ${map.withoutHeader.length} without a header, ${map.excluded.length} excluded)`)
}
