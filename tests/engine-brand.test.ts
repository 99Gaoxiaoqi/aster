/**
 * @kind regression
 *
 * The model list's brand sections.
 *
 * Aster has one gateway, so every model in the catalog hangs off the same provider and there is no
 * brand field to read. The id's prefix is the only signal, which makes two mistakes easy and both
 * of them visible: guessing a brand for a prefix nobody defined, and inventing an 「其他」 section to
 * put the leftovers in. `brandOf` answers `null` for those instead, and the list renders them above
 * the first header with no header of their own.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { brandOf, ENGINE_BRANDS, groupModelsByBrand } from '../src/shared/engine-brand'
import type { EngineModelInfo } from '../src/shared/engines'

const root = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const source = (path: string): string =>
  readFileSync(join(root, path), 'utf8').replace(/\r\n/g, '\n')

const model = (id: string): EngineModelInfo => ({ id, name: id, effortLevels: [] })

test('each known prefix names its brand, and case does not split a section', () => {
  assert.equal(brandOf('deepseek-v4.1-flash'), 'DeepSeek')
  assert.equal(brandOf('glm-4.6'), 'GLM')
  assert.equal(brandOf('qwen-max'), 'Qwen')
  assert.equal(brandOf('mimo-v2'), 'MiMo')
  assert.equal(brandOf('kimi-k2'), 'Kimi')
  // The same gateway answers both spellings depending on which model was configured; two spellings of
  // one brand must not become two sections.
  assert.equal(brandOf('DeepSeek-v4.1-flash'), 'DeepSeek')
  assert.equal(brandOf('DEEPSEEK-V4'), 'DeepSeek')
})

test('an unknown prefix is not guessed at', () => {
  assert.equal(brandOf('gpt-5'), null)
  assert.equal(brandOf('o3'), null)
  // The dash is part of the prefix: a model merely starting with the word is not that brand.
  assert.equal(brandOf('deepseek'), null)
  assert.equal(brandOf('qwen3-max'), null)
  assert.equal(brandOf('xdeepseek-v4'), null)
  assert.equal(brandOf(''), null)
  assert.equal(brandOf('   '), null)
})

test('every brand in the table is reachable by its own prefix', () => {
  const prefixes: Record<(typeof ENGINE_BRANDS)[number], string> = {
    DeepSeek: 'deepseek-',
    GLM: 'glm-',
    Qwen: 'qwen-',
    MiMo: 'mimo-',
    Kimi: 'kimi-'
  }
  for (const brand of ENGINE_BRANDS) assert.equal(brandOf(`${prefixes[brand]}x`), brand)
})

test('the list is sectioned by brand, with unknown rows headerless on top', () => {
  const sections = groupModelsByBrand([
    model('deepseek-v4.1-flash'),
    model('gpt-5'),
    model('glm-4.6'),
    model('deepseek-r2'),
    model('o3')
  ])
  // First-appearance order, with the headerless run first: putting it anywhere else would imply it
  // belonged to the section above it.
  assert.deepEqual(sections.map((section) => section.brand), [null, 'DeepSeek', 'GLM'])
  assert.deepEqual(sections[0]?.models.map((entry) => entry.id), ['gpt-5', 'o3'])
  assert.deepEqual(sections[1]?.models.map((entry) => entry.id), ['deepseek-v4.1-flash', 'deepseek-r2'])
  assert.deepEqual(sections[2]?.models.map((entry) => entry.id), ['glm-4.6'])
})

test('the header count is the number of brands, not the number of models', () => {
  const sections = groupModelsByBrand([model('deepseek-a'), model('deepseek-b'), model('deepseek-c')])
  assert.equal(sections.length, 1)
  assert.equal(sections[0]?.models.length, 3)
})

test('no section is ever named 其他 / Other', () => {
  const sections = groupModelsByBrand([model('gpt-5'), model('deepseek-a'), model('mystery-1')])
  for (const section of sections) {
    assert.notEqual(section.brand, '其他')
    assert.notEqual(section.brand, 'Other')
  }
  // The headerless run is `null`, never a string the UI could render as a heading.
  assert.equal(sections[0]?.brand, null)
})

test('a list with no known prefix renders no headers at all', () => {
  const sections = groupModelsByBrand([model('gpt-5'), model('o3')])
  assert.equal(sections.length, 1)
  assert.equal(sections[0]?.brand, null)
  assert.equal(sections[0]?.models.length, 2)
})

test('every mark is decorative: aria-hidden, drawn inline, and the name is still text', () => {
  const mark = source('src/renderer/src/engine-mark.tsx')
  assert.match(mark, /aria-hidden="true"/)
  // No <img> and no URL: the mark must draw with the window offline.
  assert.doesNotMatch(mark, /<img\b/)
  assert.doesNotMatch(mark, /https?:\/\//)
  // The two in-app runners share one mark; the two CLIs keep their own.
  assert.match(mark, /\[PI_ENGINE\]: ASTER/)
  assert.match(mark, /\[DIRECT_ENGINE\]: ASTER/)
  assert.match(mark, /\[CLAUDE_ENGINE\]: CLAUDE/)
  assert.match(mark, /\[CODEX_ENGINE\]: CODEX/)
})

test('the mark sits beside the name in all three places, never replacing it', () => {
  const panel = source('src/renderer/src/agent-panel.tsx')
  const settings = source('src/renderer/src/agent-engines-settings.tsx')
  // Menu group header, 换个引擎 row, Settings row.
  assert.equal(panel.match(/<EngineMark engineId=/g)?.length, 2)
  assert.equal(settings.match(/<EngineMark engineId=/g)?.length, 1)
  // Each mark is followed by the text in the same row, so removing the marks leaves four names.
  assert.match(panel, /<EngineMark engineId=\{menuEngine\.id\} \/>\s*<strong>\{engineLabel\(/)
  assert.match(panel, /<EngineMark engineId=\{engine\.id\} \/>\s*<span className="engine-model-name">\{engineLabel\(/)
  assert.match(settings, /<EngineMark engineId=\{row\.id\} \/>\s*<span className="engine-settings-name">\{engineLabel\(/)
})

test('the model list renders sections, and the header is not a control', () => {
  const panel = source('src/renderer/src/agent-panel.tsx')
  assert.match(panel, /groupModelsByBrand\(engine\.models\)/)
  // A header is only ever the brand; `null` renders nothing.
  assert.match(panel, /section\.brand === null \? null : <div className="engine-brand-head">\{section\.brand\}<\/div>/)
  // Static text: no button, no tab stop.
  assert.doesNotMatch(panel, /engine-brand-head[^>]*tabIndex/)
  assert.doesNotMatch(panel, /<button[^>]*engine-brand-head/)
})
