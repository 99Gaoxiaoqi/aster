import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { ACTIONS } from '../src/shared/actions.js'
import { acceleratorText } from '../src/shared/accelerator.js'
import { engineSettingsRows } from '../src/shared/engine-settings.js'
import { keybindingDisplay } from '../src/renderer/src/keybinding-display.js'
import { engineDetailLabel, engineFailureSummary } from '../src/renderer/src/copy/engine-status.js'
import { settingsHeadings } from '../src/renderer/src/copy/settings-headings.js'
import { en, zhCN } from '../src/renderer/src/messages.js'
import { toolLabel } from '../src/renderer/src/tool-row-model.js'

const ROOT = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const read = (relative: string): string => readFileSync(join(ROOT, relative), 'utf8').replace(/\r\n/g, '\n')

test('B3: keybinding chips use platform words and never show CmdOrCtrl', () => {
  assert.equal(keybindingDisplay({ accelerator: 'CmdOrCtrl+N', override: null }, 'other'), 'Ctrl+N')
  assert.equal(keybindingDisplay({ accelerator: 'CmdOrCtrl+N', override: null }, 'mac'), '⌘N')
  assert.equal(keybindingDisplay({ accelerator: 'CmdOrCtrl+Shift+T', override: null }, 'other'), 'Ctrl+Shift+T')
  assert.equal(keybindingDisplay({ accelerator: 'CmdOrCtrl+Shift+T', override: null }, 'mac'), '⇧⌘T')
  assert.equal(keybindingDisplay({ accelerator: null, override: 'CmdOrCtrl+Alt+N' }, 'other'), 'Ctrl+Alt+N')
  assert.equal(keybindingDisplay({ accelerator: null, override: null }, 'other'), null)
  for (const action of ACTIONS) {
    if (action.accelerator === null) continue
    for (const platform of ['other', 'mac'] as const) {
      const shown = acceleratorText(action.accelerator, platform)
      assert.ok(shown !== null && !shown.includes('CmdOrCtrl'), `${action.id} leaks CmdOrCtrl on ${platform}: ${shown}`)
    }
  }
  const panel = read('src/renderer/src/keybinding-settings.tsx')
  assert.match(panel, /keybindingDisplay\(row\)/, 'the keybinding chip bypasses the platform display helper')
  assert.ok(!panel.includes('row.override ?? row.accelerator ??'), 'the chip still prints the raw Electron accelerator')
})

test('B3: the schedule pane says plan everywhere, never skills', () => {
  assert.ok(!zhCN['settings.skillsOpenPage'].includes('技能'))
  assert.ok(!zhCN['settings.skillsOpenPageHint'].includes('技能'))
  assert.ok(zhCN['settings.skillsOpenPage'].includes('计划'))
  assert.ok(zhCN['settings.skillsOpenPageHint'].includes('计划'))
  assert.ok(!en['settings.skillsOpenPage'].toLowerCase().includes('skills'))
  assert.ok(!en['settings.skillsOpenPageHint'].toLowerCase().includes('skills'))
  assert.equal(settingsHeadings('zh-CN').plan, '计划')
  assert.equal(settingsHeadings('en').plan, 'Plans')
  const settings = read('src/renderer/src/settings.tsx')
  assert.match(settings, /<h3>\{headings\.plan\}<\/h3>/, 'the schedule link card is still headed skills')
})

test('B3: agent copy names web search in words, in both languages', () => {
  for (const key of ['settings.searchIntro', 'settings.searchConnected', 'settings.searchMissing'] as const) {
    assert.ok(!zhCN[key].includes('web_search'), `${key} still shows the internal tool name in Chinese`)
    assert.ok(!zhCN[key].includes('fetch_page'), `${key} still shows the internal reader name in Chinese`)
    assert.ok(!en[key].includes('web_search'), `${key} still shows the internal tool name in English`)
    assert.ok(!en[key].includes('fetch_page'), `${key} still shows the internal reader name in English`)
  }
  assert.ok(zhCN['settings.searchIntro'].includes('网页搜索'))
  assert.ok(zhCN['settings.searchMissing'].includes('网页搜索'))
  assert.ok(en['settings.searchIntro'].includes('Web search'))
  assert.ok(en['settings.searchConnected'].includes('Web search'))
  assert.equal(toolLabel('web_search', (key) => zhCN[key] ?? key), '网页搜索')
  assert.equal(toolLabel('web_search', (key) => en[key] ?? key), 'Web search')
})

test('B3: an installed CLI that failed gets a plain sentence and keeps its raw words in details', () => {
  const rows = engineSettingsRows({
    engines: [],
    unavailableEngines: [
      { id: 'codex', name: 'Codex', reason: 'codex --version exited with 1 after 278 ms', failure: 'exit' }
    ]
  })
  const row = rows.find((entry) => entry.id === 'codex')
  assert.equal(row?.failure, 'exit', 'the failure kind was dropped before the renderer')
  const zh = engineFailureSummary({ id: 'codex', name: 'Codex', failure: 'exit', reason: row?.reason }, 'zh-CN')
  assert.equal(zh, 'Codex 启动失败')
  assert.ok(!zh.includes('--version') && !zh.includes('exited'), 'the default sentence leaks the raw command')
  const enSummary = engineFailureSummary({ id: 'codex', name: 'Codex', failure: 'exit', reason: row?.reason }, 'en')
  assert.equal(enSummary, 'Codex failed to start')
  assert.notEqual(zh, enSummary)
  assert.equal(engineFailureSummary({ id: 'x', name: 'X', failure: 'timeout' }, 'zh-CN'), 'X 启动超时')
  assert.equal(engineFailureSummary({ id: 'x', name: 'X', reason: 'x --version printed no version' }, 'zh-CN'), 'X 没能报告版本号')
  assert.equal(engineDetailLabel('zh-CN'), '查看详情')
  assert.equal(engineDetailLabel('en'), 'Details')

  const panel = read('src/renderer/src/agent-engines-settings.tsx')
  assert.match(panel, /<details className="engine-settings-details">/, 'the raw engine string has no expandable details')
  assert.match(panel, /<summary>\{engineDetailLabel\(language\)\}<\/summary>/)
  assert.match(panel, /failureSummaryOf\(row\)/, 'the row does not render the human sentence')
  const detailsAt = panel.indexOf('<details className="engine-settings-details">')
  const summaryAt = panel.indexOf('<p className="engine-settings-about">{failureSummaryOf(row)}</p>')
  const rawAt = panel.indexOf('{reasonOf(row)}', detailsAt)
  const closeAt = panel.indexOf('</details>', detailsAt)
  assert.ok(summaryAt >= 0 && detailsAt > summaryAt && rawAt > detailsAt && closeAt > rawAt, 'the raw engine words must stay inside the expandable details after the summary')
  const styles = read('src/renderer/src/styles.css')
  assert.match(styles, /\.engine-settings-details > summary \{[^}]*font-size:/)
})

test('B3: English uses American spelling for color, including the theme and group labels', () => {
  assert.equal(en['settings.themeColor'], 'Theme color')
  assert.ok(!en['settings.themeColorHint'].includes('colour'))
  assert.equal(en['chrome.groupColor'], 'Group color')
  assert.ok(!en['settings.themeColor'].includes('colour'))
  const actions = read('src/shared/actions.ts')
  assert.ok(!actions.includes('Change group colour'))
  assert.match(actions, /en: 'Change group color'/)
})
