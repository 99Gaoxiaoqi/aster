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
// One implementation, two consumers: scripts/i18n-head-audit.mjs transpiles this same file. Keeping a copy
// here is how the tool drifted and reported a phantom key from a comment - see the module's own comment.
import { keysInSource } from '../scripts/lib/i18n-keys.mjs'

/**
 * Lines a converted file may still keep in Chinese, each with the reason.
 *
 * Empty: the three-line `<code>` hint that needed a rich-text translator was deleted with the
 * explanatory-copy pass, so every converted file now reads its words from the catalog.
 *
 * Files whose strings have been moved into the catalogs, with the lane that owns each one, follow below.
 * The owner column exists because the next person to see a red needs to know who can move a file into the
 * list - a bare path leaves them guessing, and guessing is what turns a gate into a conversation.
 */
const ALLOWED: ReadonlyArray<{ file: string; contains: string; reason: string }> = []

const CONVERTED: ReadonlyArray<{ file: string; owner: string }> = [
  { file: 'src/renderer/src/sidebar-toolbar.tsx', owner: '@Walter' },
  { file: 'src/renderer/src/relative-time.ts', owner: '@Walter' },
  { file: 'src/renderer/src/permissions-view.tsx', owner: '@Walter' },
  { file: 'src/renderer/src/skills-page.tsx', owner: '@Aster_dev' },
  { file: 'src/renderer/src/agent-engines-settings.tsx', owner: '@Aster_dev' },
  { file: 'src/renderer/src/adblock-settings.tsx', owner: '@Walter' },
  { file: 'src/renderer/src/find-bar.tsx', owner: '@Walter' },
  { file: 'src/renderer/src/default-browser-settings.tsx', owner: '@Walter' },
  { file: 'src/renderer/src/keybinding-settings.tsx', owner: '@Walter' },
  { file: 'src/renderer/src/update-settings.tsx', owner: '@Walter' },
  { file: 'src/renderer/src/mcp-settings.tsx', owner: '@Walter' },
  { file: 'src/renderer/src/behaviour-settings.tsx', owner: '@Walter' },
  { file: 'src/renderer/src/settings.tsx', owner: '@Walter' },
  { file: 'src/renderer/src/route-lines.ts', owner: '@Walter' },
  // Susan converted these two; registering them is what makes gates 3 and 4 cover them at all. Without an
  // entry, a later edit can put a literal Chinese string back and nothing complains - the conversion would be
  // unprotected while looking finished.
  { file: 'src/renderer/src/first-run.tsx', owner: '@Susan' },
  { file: 'src/renderer/src/import-settings.tsx', owner: '@Susan' },
  { file: 'src/renderer/src/chrome.tsx', owner: '@Walter' },
  { file: 'src/renderer/src/agent-panel.tsx', owner: '@lane-ux' },
  { file: 'src/renderer/src/permission-card.tsx', owner: '@lane-ux' },
  { file: 'src/renderer/src/tool-row-model.ts', owner: '@lane-ux' },
  { file: 'src/renderer/src/command-palette.tsx', owner: '@Walter' },
  { file: 'src/renderer/src/pins.tsx', owner: '@Walter' },
  { file: 'src/renderer/src/peek.tsx', owner: '@Walter' },
  { file: 'src/renderer/src/context-menu.tsx', owner: '@Walter' },
  { file: 'src/renderer/src/adblock-allowlist.ts', owner: '@Walter' },
  { file: 'src/renderer/src/palette-history.ts', owner: '@Walter' },
  { file: 'src/renderer/src/palette-tabs.ts', owner: '@Walter' },
  // Converted after Cindy approved moving the words out of the shared table: the kinds stay there as data, the
  // copy is looked up by kind through literal key tables in this component.
  { file: 'src/renderer/src/clear-data-settings.tsx', owner: '@Walter' },
  { file: 'src/renderer/src/spaces-bar.tsx', owner: '@痞老板' }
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
    for (const key of keysInSource(readFileSync(file, 'utf8'))) keys.add(key)
  }
  return keys
}

test('both catalogs carry the same keys, and no blanks', () => {
  const audit = auditCatalogs(zhCN, en)
  assert.deepEqual(audit.missing, [], 'a key in one language and not the other renders a marker for half the users')
  assert.deepEqual(audit.blank, [], 'a blank string renders as nothing, which looks intentional')
})

test('the scanner counts code, not prose, and not the prefix of a computed key', () => {
  const source = [
    '// a comment cannot ask for a key: t(\'ghost.comment\')',
    '/* block comment: t(\'ghost.block\') */',
    "const a = t('real.one')",
    "const b = t('real.two', { count: 1 })",
    "const c = t('ghost.prefix.' + variable)",
    "const d = t('real.three')"
  ].join('\n')
  assert.deepEqual(keysInSource(source).sort(), ['real.one', 'real.three', 'real.two'])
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

/**
 * One line with its block comments removed - but only where a block comment can start, i.e. outside quotes.
 *
 * A plain block-comment regex over a single line also matches `'*\/中文*\/'`-style string literals that look like
 * a comment: the line then reads as containing no Chinese and the gate goes quiet. Measured before this existed:
 * `const s = '\/*中文*\/'` produced `const s = ''` and was not reported.
 *
 * `codeOnly` is not used here because it also strips a trailing `//`, and this gate deliberately keeps those
 * (see the doc comment below). Only the block-comment question is answered here, one line at a time.
 */
const withoutBlockComments = (line: string): string => {
  let out = ''
  let quote: string | null = null
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index]
    if (quote !== null) {
      out += character
      if (character === '\\') {
        out += line[index + 1] ?? ''
        index += 1
      } else if (character === quote) quote = null
      continue
    }
    if (character === "'" || character === '"' || character === '`') {
      quote = character
      out += character
      continue
    }
    if (character === '/' && line[index + 1] === '*') {
      const close = line.indexOf('*/', index + 2)
      if (close === -1) break
      index = close + 1
      continue
    }
    out += character
  }
  return out
}

/**
 * Lines that hold Chinese a person reads, ignoring comments.
 *
 * Comments in this codebase are written in Chinese on purpose, so a gate that counted them would be red for
 * ever and would be switched off within a day. The rule is deliberately line-based: a comment-only line
 * starts with a line-comment marker, a leading asterisk, or an opened block comment, and a block comment on a
 * single line is stripped before the test. A comment trailing real code on the same line is still counted,
 * because getting that right needs a scanner rather than a regex and a false red beats a false green.
 */
const chineseCodeLines = (source: string): Array<{ text: string; index: number }> => {
  const out: Array<{ text: string; index: number }> = []
  const lines = source.split(/\r?\n/)
  lines.forEach((line, position) => {
    const trimmed = line.trim()
    if (trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*')) return
    const withoutBlock = withoutBlockComments(line)
    if (/[\u4e00-\u9fff]/.test(withoutBlock)) out.push({ text: line.trim(), index: position + 1 })
  })
  return out
}

test('no converted file still contains bare Chinese', () => {
  assert.ok(CONVERTED.length > 0)
  for (const { file } of CONVERTED) {
    const allowed = ALLOWED.filter((entry) => entry.file === file)
    const offenders = chineseCodeLines(readFileSync(file, 'utf8'))
      .filter((entry) => !allowed.some((exception) => entry.text.includes(exception.contains)))
      .map((entry) => `${file}:${entry.index}: ${entry.text}`)
    assert.deepEqual(offenders, [], 'these lines still hold literal Chinese instead of a catalog key')
  }
})

// An exception without a reason is how a gate starts lying: the next person cannot tell a known limitation
// from a line somebody simply did not want to convert.
test('every exception explains itself and still matches something', () => {
  for (const exception of ALLOWED) {
    assert.ok(
      exception.reason.trim().split(/\s+/).length >= 8,
      `${exception.file}: the exception needs a real reason`
    )
    const lines = chineseCodeLines(readFileSync(exception.file, 'utf8'))
    assert.ok(
      lines.some((entry) => entry.text.includes(exception.contains)),
      `${exception.file}: the exception matches nothing, so it hides a conversion that already happened`
    )
  }
})

// The gate above must not pass a file merely because it could not see anything: a fixture whose Chinese sits
// on an ordinary line has to be caught, or "clean" means "the scanner found nothing".
test('the scanner itself finds Chinese on a normal line and ignores a comment line', () => {
  const sample = ['// 这是注释，不算', ' * 这也是注释', 'const label = \'这是文案\'', '<p>这也是文案</p>'].join('\n')
  const found = chineseCodeLines(sample)
  assert.equal(found.length, 2, 'exactly the two code lines must be reported')
  assert.match(found[0]?.text ?? '', /const label/)
})

test('the converted file list does not name a file that no longer exists', () => {
  for (const { file, owner } of CONVERTED) {
    assert.ok(owner.startsWith('@'), `${file} is listed as converted without an owner`)
    assert.doesNotThrow(() => readFileSync(file, 'utf8'), `${file} is listed as converted but is gone`)
  }
})

/**
 * Values that are Chinese in the English catalog on purpose.
 *
 * One entry, and the reason is in the value: `language.zh` is the name of Chinese written in Chinese,
 * because someone looking for it in an English window should not have to infer it. Everything else in
 * that table is read by an English speaker and must be English - a key-for-key match with the Chinese
 * catalog says nothing about whether the value was translated or copied across.
 */
const CHINESE_ON_PURPOSE: Record<string, string> = {
  'language.zh': 'a language is named in its own language, in every catalog'
}

test('the English catalog carries English, not Chinese copied across', () => {
  const offenders = Object.entries(en)
    .filter(([key, value]) => CHINESE_ON_PURPOSE[key] === undefined && /[\u4e00-\u9fff]/.test(value))
    .map(([key, value]) => `${key}: ${value}`)
  assert.deepEqual(offenders, [], 'these English entries are still Chinese:\n  ' + offenders.join('\n  '))
})
