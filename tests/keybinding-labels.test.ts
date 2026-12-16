/**
 * The keybinding settings row used to render the action table's bilingual `{zh, en}` object as a
 * React child, which made the whole settings window white (#217). These assertions pin both the
 * language choice and the component's use of it, without needing a DOM harness.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { keybindingRowLabel } from '../src/renderer/src/keybinding-labels.js'

const ROOT = process.env.ASTER_REPO_ROOT ?? ''
if (ROOT === '') throw new Error('the test runner must pass ASTER_REPO_ROOT')

test('the keybinding row label follows the active language instead of drawing the bilingual object', () => {
  const row = { id: 'tabs:create', label: { zh: '旧标签', en: 'Old tab' } }
  assert.equal(keybindingRowLabel(row, 'zh-CN'), '新标签页', 'a known action reads the action table')
  assert.equal(keybindingRowLabel(row, 'en'), 'New tab')
  assert.equal(
    keybindingRowLabel({ id: 'future:action', label: { zh: '未来动作', en: 'Future action' } }, 'en'),
    'Future action',
    'an unknown id still falls back to a string in the active language'
  )
})

test('the settings pane passes the active language to the row helper and never renders row.label', () => {
  const source = readFileSync(path.join(ROOT, 'src/renderer/src/keybinding-settings.tsx'), 'utf8')
  assert.match(source, /const language = useLanguage\(\)/, 'the pane subscribes to the interface language')
  assert.match(source, /keybindingRowLabel\(row, language\)/, 'the row label goes through the language-aware helper')
  assert.doesNotMatch(source, /\{row\.label\}/, 'the bilingual object must never be rendered directly')
})
