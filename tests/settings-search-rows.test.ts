import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { ACTIONS } from '../src/shared/actions.js'
import { en, zhCN } from '../src/renderer/src/messages.js'
import {
  matchSettingsRows,
  resolveBestSettingsSection,
  searchSettingsSections,
  SETTINGS_ROWS
} from '../src/renderer/src/settings-sections.js'

const root = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const read = (path: string): string => readFileSync(join(root, path), 'utf8')

/** The nine panes in the shape the surface holds: catalog keys for the label and the word bag. */
const PANE_KEYS = [
  ['general', 'settings.pane.general', 'settings.words.general'],
  ['browsing', 'settings.pane.browsing', 'settings.words.browsing'],
  ['agent', 'settings.pane.agent', 'settings.words.agent'],
  ['profiles', 'settings.pane.profiles', 'settings.words.profiles'],
  ['privacy', 'settings.pane.privacy', 'settings.words.privacy'],
  ['signins', 'settings.pane.signins', 'settings.words.signins'],
  ['extensions', 'settings.pane.extensions', 'settings.words.extensions'],
  ['schedule', 'settings.pane.schedule', 'settings.words.schedule'],
  ['keys', 'settings.pane.keys', 'settings.words.keys']
] as const

const panes = (catalog: Record<string, string>): Array<{ id: string; label: string; words: string }> =>
  PANE_KEYS.map(([id, label, words]) => ({ id, label: catalog[label] ?? '', words: catalog[words] ?? '' }))

const search = (
  query: string,
  catalog: Record<string, string> = zhCN,
  live: ReadonlyMap<string, readonly string[]> = new Map()
) => {
  const shown = searchSettingsSections(
    panes(catalog),
    query,
    (pane) => `${pane.label} ${pane.words}`,
    SETTINGS_ROWS,
    (pane) => live.get(pane.id) ?? []
  )
  return { shown, best: resolveBestSettingsSection(shown, 'general', null) }
}

/** The audit's 24 common settings words and the pane each one must open. */
const AUDIT: ReadonlyArray<readonly [string, string]> = [
  ['主题', 'general'],
  ['深色', 'general'],
  ['语言', 'general'],
  ['字体', 'general'],
  ['字号', 'general'],
  ['代理', 'browsing'],
  ['清除', 'privacy'],
  ['缓存', 'privacy'],
  ['默认浏览器', 'general'],
  ['更新', 'general'],
  ['导入', 'general'],
  ['扩展', 'extensions'],
  ['快捷键', 'keys'],
  ['模型', 'agent'],
  ['密钥', 'agent'],
  ['登录', 'signins'],
  ['下载', 'browsing'],
  ['弹窗', 'browsing'],
  ['日志', 'browsing'],
  ['广告', 'privacy'],
  ['计划', 'schedule'],
  ['定时', 'schedule'],
  ['搜索', 'agent'],
  ['主', 'general']
]

test('the row index names every pane and every row carries both languages', () => {
  const ids = new Set<string>()
  for (const pane of PANE_KEYS) {
    const rows = SETTINGS_ROWS.filter((row) => row.pane === pane[0])
    assert.ok(rows.length > 0, `${pane[0]} has no indexed rows`)
  }
  for (const row of SETTINGS_ROWS) {
    assert.ok(!ids.has(row.id), `duplicate row id ${row.id}`)
    ids.add(row.id)
    assert.ok(PANE_KEYS.some((pane) => pane[0] === row.pane), `${row.id} names an unknown pane ${row.pane}`)
    assert.ok(row.zh.trim().length > 0, `${row.id} has no Chinese label`)
    assert.ok(row.en.trim().length > 0, `${row.id} has no English label`)
  }
})

test('the shortcuts pane indexes every action that has a key, from the shared action table', () => {
  const keyed = ACTIONS.filter((action) => action.accelerator !== null)
  const rows = SETTINGS_ROWS.filter((row) => row.pane === 'keys')
  for (const action of keyed) {
    const row = rows.find((candidate) => candidate.id === `keys.${action.id}`)
    assert.ok(row !== undefined, `no shortcut row for ${action.id}`)
    assert.equal(row.zh, action.label.zh)
    assert.equal(row.en, action.label.en)
    assert.ok(row.zhWords?.includes(action.accelerator ?? '') === true, `${action.id} does not carry its key`)
  }
})

test('all 24 audit words open the pane the person expects, with at least one row hit', () => {
  for (const [query, expected] of AUDIT) {
    const { shown, best } = search(query)
    assert.equal(best, expected, `${query} opened ${String(best)} instead of ${expected}`)
    const hit = shown.find((entry) => entry.section.id === expected)
    assert.ok(hit !== undefined && hit.hits.length > 0, `${query} opened ${expected} with no row to jump to`)
  }
})

test('the five words that used to find nothing locate their actual rows', () => {
  const rowFor = (query: string): string | undefined => search(query).shown.find((hit) => hit.section.id === search(query).best)?.hits[0]?.row.id
  assert.equal(rowFor('代理'), 'browsing.proxy')
  assert.equal(rowFor('日志'), 'browsing.logs')
  assert.equal(rowFor('弹窗'), 'browsing.newWindowTarget')
  assert.equal(rowFor('深色'), 'general.theme')
  assert.equal(rowFor('字体'), 'general.fontScale')
})

test('English words find the same rows in the English interface, and a Chinese word still works there', () => {
  for (const [query, expected, row] of [
    ['proxy', 'browsing', 'browsing.proxy'],
    ['logs', 'browsing', 'browsing.logs'],
    ['popup', 'browsing', 'browsing.newWindowTarget'],
    ['dark', 'general', 'general.theme'],
    ['font', 'general', 'general.fontScale'],
    ['代理', 'browsing', 'browsing.proxy'],
    ['字体', 'general', 'general.fontScale']
  ] as const) {
    const { shown, best } = search(query, en)
    assert.equal(best, expected, `${query} in English opened ${String(best)}`)
    const hit = shown.find((entry) => entry.section.id === expected)
    assert.equal(hit?.hits[0]?.row.id, row, `${query} in English ranked the wrong row first`)
  }
})

test('a pane whose own word bag matches keeps its place over a row that only mentions the word', () => {
  // 下载 is in Browsing's word bag and is also a shortcut row in Keys; the pane-level match must win.
  const { shown, best } = search('下载')
  const browsing = shown.find((entry) => entry.section.id === 'browsing')
  const keys = shown.find((entry) => entry.section.id === 'keys')
  assert.ok(browsing !== undefined && keys !== undefined)
  assert.ok(browsing.score > keys.score)
  assert.equal(best, 'browsing')
  assert.equal(browsing.hits[0]?.row.id, 'browsing.tidyDownloads')
})

test('a clicked result stays open for as long as the query stands, and is dropped once it is not shown', () => {
  const { shown } = search('代理')
  assert.equal(resolveBestSettingsSection(shown, 'general', 'browsing'), 'browsing')
  assert.equal(resolveBestSettingsSection(shown, 'general', 'general'), 'browsing', 'a pinned pane that no longer matches is ignored')
  const { shown: download } = search('下载')
  assert.equal(resolveBestSettingsSection(download, 'browsing', 'keys'), 'keys', 'the person may pick the shortcut row instead')
})

test('rows read from the live pane make dynamic rows and current control values searchable', () => {
  const live = new Map<string, readonly string[]>([
    ['extensions', ['ublock origin 1.60.0 enabled pin to the toolbar options reload remove']]
  ])
  const { shown, best } = search('uBlock', zhCN, live)
  assert.equal(best, 'extensions')
  const hit = shown.find((entry) => entry.section.id === 'extensions')
  assert.equal(hit?.liveHits, 1)
  // The current theme value "深色" is the kind of text only the live DOM carries.
  const dark = new Map<string, readonly string[]>([['general', ['主题 深色 跟随系统']]])
  assert.equal(search('深色', zhCN, dark).best, 'general')
})

test('an empty query keeps every pane in order and no match is no pane at all', () => {
  const { shown, best } = search('   ')
  assert.deepEqual(shown.map((entry) => entry.section.id), PANE_KEYS.map((pane) => pane[0]))
  assert.ok(shown.every((entry) => entry.hits.length === 0 && entry.score === 0))
  assert.equal(best, 'general')
  const none = search('zzzz-not-a-setting')
  assert.deepEqual(none.shown, [])
  assert.equal(none.best, null)
})

test('the empty state copy is human, bilingual, and drawn once in the settings surface', () => {
  assert.equal(zhCN['settings.noMatches'], '没有找到设置，换个词试试')
  assert.equal(en['settings.noMatches'], 'No settings found. Try another word.')
  assert.ok(!Object.values(zhCN).includes('没有匹配的分区'), 'the old section-only copy must be gone')
  const source = read('src/renderer/src/settings.tsx')
  assert.equal(source.split("t('settings.noMatches')").length - 1, 1, 'the empty state must be rendered exactly once')
})

test('the surface counts hits per pane, waits for rows, scrolls to the row and washes it for a moment', () => {
  const source = read('src/renderer/src/settings.tsx')
  assert.ok(source.includes('className="settings-nav-count">{count}</span>'), 'the nav result must show a match count')
  assert.ok(source.includes('collectLiveRows(root)'), 'the live pane must feed the index')
  assert.ok(source.includes('findSettingsRow(root, topLabel, needle)'), 'the jump must look for the row by its label')
  assert.ok(source.includes('scrollIntoView({ block: \'center\', inline: \'nearest\''), 'the row must scroll into view')
  assert.ok(source.includes("prefers-reduced-motion: reduce") && source.includes("reduced ? 'auto' : 'smooth'"), 'reduced motion must switch the scroll to instant')
  assert.ok(source.includes('target.classList.add(HIGHLIGHT_CLASS)'), 'the found row must be highlighted')
  assert.ok(source.includes('target.classList.remove(HIGHLIGHT_CLASS)'), 'the highlight must be removed again')
  assert.ok(source.includes('HIGHLIGHT_MS = 1800'), 'the highlight must be brief')
  assert.ok(source.includes('[160, 400, 800, 1200]'), 'a late layout shift must not leave the row out of view')
  assert.ok(source.includes('new ResizeObserver(() => place(true))'), 'a card that grows after the settle must re-centre the row at once')
  assert.ok(source.includes("target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: instant ? 'auto' : behavior })"), 'a layout-shift re-centre must snap instead of animating')
  const styles = read('src/renderer/src/styles.css')
  assert.ok(styles.includes('.settings-row-hit') && styles.includes('@keyframes settings-row-wash'))
  assert.equal(styles.split('@media (prefers-reduced-motion: reduce)').length - 1, 1, 'one reduced-motion block only')
})

test('row scoring prefers a label match to a word match to a hint match', () => {
  const rows = SETTINGS_ROWS
  const labelHit = matchSettingsRows(rows, '代理')[0]
  assert.equal(labelHit?.row.id, 'browsing.proxy')
  const hintHit = matchSettingsRows(rows, 'target=_blank')[0]
  assert.ok(hintHit !== undefined && hintHit.row.id === 'browsing.newWindowTarget')
  assert.ok((labelHit?.score ?? 0) > (hintHit?.score ?? 0))
})
