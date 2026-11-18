// Update tests/clear-data.test.ts for the shared module that no longer carries copy.
//
// The assertions move from "the Chinese says X" to "the shape is right and the words come from the caller" -
// a test that pinned 退出登录 would fail the moment English became the source language, without anything
// being wrong.
import { readFileSync, writeFileSync } from 'node:fs'

const FILE = 'tests/clear-data.test.ts'
const original = readFileSync(FILE, 'utf8')

const pairs = [
  [
    "import {\n  CLEAR_COPY,\n  CLEAR_KINDS,\n  megabytes,\n  sanitizeSelection,\n  summarize,\n  type ClearCounts\n} from '../src/shared/clear-data.js'",
    "import { CLEAR_KINDS, megabytes, sanitizeSelection, summarize, type ClearCounts } from '../src/shared/clear-data.js'\n\n// The shared module holds kinds, not words: the labels arrive from the caller, which is what lets the same\n// table serve any language. These stubs stand in for the catalog, so the sentence shape stays under test.\nconst label = (kind: string): string => `[${kind}] {count}`\nconst EMPTY = 'nothing selected'"
  ],
  [
    "test('every kind has copy, and the copy says what it costs', () => {\n  for (const kind of CLEAR_KINDS) {\n    const labels = CLEAR_COPY[kind]\n    assert.ok(labels.title.length > 0, `${kind} has no title`)\n    assert.ok(labels.cost.length > 8, `${kind} does not say what is lost`)\n  }\n  // Cookies are the expensive one, and the sentence has to admit it.\n  assert.match(CLEAR_COPY.cookies.cost, /退出登录/)\n})",
    "test('the shared module carries kinds, not copy', () => {\n  // The conversion's whole point: no user-facing sentence lives here any more, so this file cannot decide the\n  // language the reader gets. If copy ever comes back, this test is where it shows up.\n  const source = readFileSync(new URL('../src/shared/clear-data.ts', import.meta.url), 'utf8')\n  const codeLines = source\n    .split(/\\r?\\n/)\n    .filter((line) => {\n      const trimmed = line.trim()\n      return !(trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*'))\n    })\n  assert.deepEqual(\n    codeLines.filter((line) => /[\\u4e00-\\u9fff]/.test(line)),\n    [],\n    'a Chinese sentence on a code line means the copy moved back into the shared table'\n  )\n  assert.equal(CLEAR_KINDS.length, 4, 'the kinds themselves are data and stay')\n})"
  ],
  ["assert.equal(summarize([], counts), '什么都没选。')", "assert.equal(summarize([], counts, label, EMPTY), EMPTY, 'the empty sentence is supplied too')"],
  [
    "  const line = summarize(['history', 'activity'], counts)\n  assert.match(line, /浏览历史：12 条/)\n  assert.match(line, /活动记录：0 条/, 'a zero count must still be shown, not omitted')\n  const cache = summarize(['cache'], counts)\n  assert.match(cache, /148 MB/)",
    "  const line = summarize(['history', 'activity'], counts, label, EMPTY)\n  assert.match(line, /\\[history\\] 12/, line)\n  assert.match(line, /\\[activity\\] 0/, 'a zero count must still be shown, not omitted: ' + line)\n  assert.ok(line.includes('; '), 'kinds are separated, so two counts cannot read as one number')\n  const cache = summarize(['cache'], counts, label, EMPTY)\n  assert.match(cache, /\\[cache\\] 148/)"
  ]
]

const missing = pairs.filter(([from]) => !original.includes(from)).map(([from]) => from.slice(0, 70))
if (missing.length > 0) {
  console.error('anchors missing, nothing written:\n  ' + missing.join('\n  '))
  process.exit(1)
}

let next = original
for (const [from, to] of pairs) next = next.split(from).join(to)
if (next === original) {
  console.error('no change')
  process.exit(1)
}
if (!next.includes("import { readFileSync } from 'node:fs'") && next.includes('readFileSync(new URL')) {
  next = next.replace("import test from 'node:test'", "import { readFileSync } from 'node:fs'\nimport test from 'node:test'")
}
writeFileSync(FILE, next)
console.log('  updated tests/clear-data.test.ts')
