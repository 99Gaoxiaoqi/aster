/**
 * @kind regression
 *
 * The two gates an i18n migration needs, and the reason each one has to be a gate rather than a habit.
 *
 * Gate 1: every key the code asks for exists in every language. A missing key renders a marker, which is
 * visible - but visible only to whoever is running that language at that moment. The user on the other
 * locale finds it; we do not.
 *
 * Gate 2: every converted file has no bare Chinese left. This one is deliberately scoped to a file list,
 * because a repo-wide rule would go red on files other people are editing right now, and a gate that
 * blocks unrelated work gets disabled.
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { auditCatalogs, placeholdersOf } from '../src/renderer/src/i18n.js'
import { en, zhCN } from '../src/renderer/src/messages.js'

/**
 * Files whose strings have been moved into the catalogs, with the lane that owns each one.
 *
 * Add a file when you convert it; do not add it here to silence the gate for a file you have not touched.
 * The owner column exists because the next person to see a red needs to know who can move a file into this
 * list - a bare path leaves them guessing, and guessing is what turns a gate into a conversation.
 */
const CONVERTED: ReadonlyArray<{ file: string; owner: string }> = [
  { file: 'src/renderer/src/sidebar-toolbar.tsx', owner: '@Walter' },
  { file: 'src/renderer/src/relative-time.ts', owner: '@Walter' },
  { file: 'src/renderer/src/permissions-view.tsx', owner: '@Walter' }
]

/** Keys that are deliberately identical in both languages: proper nouns, unit symbols, empty labels. */
const SAME_IN_BOTH = new Set<string>([])

const walk = (dir: string): string[] => {
  const out: string[] = []
  for (const name of readdirSync(dir)) {
    const path = join(dir, name)
    if (statSync(path).isDirectory()) out.push(...walk(path))
    else if (path.endsWith('.ts') || path.endsWith('.tsx')) out.push(path.replace(/\\/g, '/'))
  }
  return out
}

/** Every `t('some.key')` / `t("some.key")` in the renderer. */
const usedKeys = (): Set<string> => {
  const keys = new Set<string>()
  for (const file of walk('src/renderer/src')) {
    const source = readFileSync(file, 'utf8')
    for (const match of source.matchAll(/\bt\(\s*'([^']+)'/g)) keys.add(match[1] ?? '')
    for (const match of source.matchAll(/\bt\(\s*"([^"]+)"/g)) keys.add(match[1] ?? '')
  }
  keys.delete('')
  return keys
}

test('both catalogs carry the same keys, and no blanks', () => {
  const audit = auditCatalogs(zhCN, en)
  assert.deepEqual(audit.missing, [], 'a key in one language and not the other renders a marker for half the users')
  assert.deepEqual(audit.blank, [], 'a blank string renders as nothing, which looks intentional')
})

test('every key the code asks for exists in both languages', () => {
  const keys = usedKeys()
  assert.ok(keys.size > 0, 'the scan found no t() calls at all, so this proves nothing')
  const audit = auditCatalogs(zhCN, en, keys)
  assert.deepEqual(audit.missing, [])
  const absent = [...keys].filter((key) => zhCN[key] === undefined || en[key] === undefined)
  assert.deepEqual(absent, [], 'these keys are asked for and not defined')
})

test('the two translations of one key agree about its placeholders', () => {
  for (const key of Object.keys(zhCN)) {
    const zh = placeholdersOf(zhCN[key] ?? '')
    const other = placeholdersOf(en[key] ?? '')
    assert.deepEqual(other, zh, `${key}: a placeholder in one language and not the other prints a brace to the user`)
  }
})

test('a translation is not just the key repeated, unless it is deliberately identical', () => {
  for (const key of Object.keys(en)) {
    if (SAME_IN_BOTH.has(key)) continue
    assert.notEqual(en[key], key, `${key}: the English table contains the key itself, which is an unfinished entry`)
  }
})

test('no converted file still contains bare Chinese', () => {
  assert.ok(CONVERTED.length > 0)
  for (const { file } of CONVERTED) {
    const source = readFileSync(file, 'utf8')
    const lines = source.split(/\r?\n/)
    const offenders = lines
      .map((line, index) => ({ line, index: index + 1 }))
      .filter((entry) => /[\u4e00-\u9fff]/.test(entry.line))
      .map((entry) => `${file}:${entry.index}: ${entry.line.trim()}`)
    assert.deepEqual(offenders, [], 'these lines still hold literal Chinese instead of a catalog key')
  }
})

test('the converted file list does not name a file that no longer exists', () => {
  for (const { file, owner } of CONVERTED) {
    assert.ok(owner.startsWith('@'), `${file} is listed as converted without an owner`)
    assert.doesNotThrow(() => readFileSync(file, 'utf8'), `${file} is listed as converted but is gone`)
  }
})
