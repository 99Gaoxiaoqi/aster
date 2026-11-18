// Update the three test files for the `t` parameter, and assert KEYS instead of Chinese wording.
// A test that pins a sentence pins the product to one language; a test on a key survives translation.
import { readFileSync, writeFileSync } from 'node:fs'

const STUB = `// A stub translator: it returns the key, with params appended, so an assertion can name the key rather than
// depend on the wording. The real translations live in messages.ts and are checked by the catalog gate.
const t = (key: string, params?: Record<string, string | number>): string =>
  params === undefined ? key : key + ' ' + Object.values(params).join(' ')
`

const edits = [
  {
    file: 'tests/adblock-allowlist.test.ts',
    pairs: [
      [
        "test('the screen never prints a count the engine cannot back', () => {",
        STUB + "\ntest('the screen never prints a count the engine cannot back', () => {"
      ],
      ['const unwired = blockCountLabel(true, \'unwired\', 0)', "const unwired = blockCountLabel(true, 'unwired', 0, t)"],
      [
        "assert.ok(!unwired.includes('0'), 'an unwired engine must not show a zero count: ' + unwired)",
        "assert.equal(unwired, 'adblock.unwired', 'the unwired state names itself instead of printing a count')"
      ],
      [
        "  assert.equal(blockCountLabel(false, 'wired', 12), '广告拦截已关闭')\n  assert.ok(blockCountLabel(true, 'wired', 12).includes('12'))",
        "  assert.equal(blockCountLabel(false, 'wired', 12, t), 'adblock.off')\n  assert.equal(blockCountLabel(true, 'wired', 12, t), 'adblock.blocked 12', 'a measured count is passed through')"
      ]
    ]
  },
  {
    file: 'tests/palette-history.test.ts',
    pairs: [
      ['import { HISTORY_ROWS, MIN_QUERY', STUB + '\nimport { HISTORY_ROWS, MIN_QUERY'],
      ["historyRow(visit('https://github.com/a', 'anthropics')).label", "historyRow(visit('https://github.com/a', 'anthropics'), t).label"],
      ["historyRow(visit('https://github.com/a', '   ')).label", "historyRow(visit('https://github.com/a', '   '), t).label"],
      ["historyRow(visit('https://github.com/a/b', 'x')).detail", "historyRow(visit('https://github.com/a/b', 'x'), t).detail"],
      ["historyRow(visit('aster://history', 'History')).detail", "historyRow(visit('aster://history', 'History'), t).detail"]
    ]
  },
  {
    file: 'tests/palette-tabs.test.ts',
    pairs: [
      ['import { matchTabs, tabRowLabel }', STUB + '\nimport { matchTabs, tabRowLabel }'],
      ["assert.equal(tabRowLabel(untitled).title, '未命名标签页')", "assert.equal(tabRowLabel(untitled, t).title, 'palette.untitledTab', 'an untitled tab asks the catalog rather than naming itself in one language')"],
      ["assert.equal(tabRowLabel(untitled).detail, 'index.html')", "assert.equal(tabRowLabel(untitled, t).detail, 'index.html')"]
    ]
  }
]

const problems = []
const originals = new Map()
for (const edit of edits) {
  const text = readFileSync(edit.file, 'utf8')
  originals.set(edit.file, text)
  for (const [from] of edit.pairs) if (!text.includes(from)) problems.push(`${edit.file}: ${from.slice(0, 60)}`)
}
if (problems.length > 0) {
  console.error('nothing written:\n  ' + problems.join('\n  '))
  process.exit(1)
}
for (const edit of edits) {
  const text = originals.get(edit.file)
  let next = text
  for (const [from, to] of edit.pairs) next = next.split(from).join(to)
  if (next === text) {
    console.error(`${edit.file}: no change`)
    process.exit(1)
  }
  writeFileSync(edit.file, next)
  console.log('  updated ' + edit.file)
}
