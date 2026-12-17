/**
 * @kind regression
 *
 * A legacy chat that could not be migrated is still readable but must not look writable: the composer is
 * disabled, a one-line notice sits above it, and the conversation list marks the row read-only and
 * disables rename/delete. The read-only fact already travels as `AgentState.chatReadOnly` and
 * `ChatSummary.readOnly`; this file pins that the renderer actually reads both.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { readOnlyNotice, readOnlyPlaceholder, readOnlyTag } from '../src/renderer/src/copy/agent-readonly.js'
import { effortLabel } from '../src/renderer/src/engine-label.js'

const root = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const read = (rel: string): string => readFileSync(join(root, rel), 'utf8')

test('read-only copy exists in both languages and the two differ', () => {
  for (const fn of [readOnlyNotice, readOnlyPlaceholder, readOnlyTag]) {
    const zh = fn('zh-CN')
    const en = fn('en')
    assert.ok(zh.trim().length > 0)
    assert.ok(en.trim().length > 0)
    assert.notEqual(zh, en)
    assert.equal(fn(), zh, 'the default language is Chinese, like the catalogs')
  }
  assert.match(readOnlyNotice('zh-CN'), /只读/)
  assert.match(readOnlyNotice('en'), /read-only/i)
})

test('the panel reads AgentState.chatReadOnly and disables the composer with a notice', () => {
  const panel = read('src/renderer/src/agent-panel.tsx')
  assert.match(panel, /const readOnly = agent\.chatReadOnly === true/)
  assert.match(panel, /<p className="agent-readonly-note" role="status">\{readOnlyNotice\(language\)\}<\/p>/)
  assert.match(panel, /<textarea\s+disabled=\{readOnly\}/)
  assert.match(panel, /placeholder=\{readOnly \? readOnlyPlaceholder\(language\) : canRun \?/)
  assert.match(panel, /if \(readOnly\) return\s*\n\s*if \(!canRun\) return/, 'submit() must refuse before the engine gate')
  assert.match(panel, /disabled=\{\s*readOnly \|\|\s*!canRun \|\|/, 'the send button must be disabled on a read-only chat')
  assert.match(panel, /data-disabled-reason=\{readOnly \? readOnlyNotice\(language\) : undefined\} disabled=\{readOnly\}/)
  assert.match(panel, /disabled=\{readOnly \|\| activeTab === undefined\}/)
  assert.match(panel, /disabled=\{readOnly \|\| \(run !== null && runInFlight\(run\.phase\)\)\}/)
  assert.match(panel, /available=\{!readOnly && agent\.messages\.length > 0\}/)
  assert.match(panel, /readOnlyReason=\{readOnly \? readOnlyNotice\(language\) : undefined\}/)
})

test('the message stream disables branching on a read-only chat', () => {
  const stream = read('src/renderer/src/agent-message-stream.tsx')
  assert.match(stream, /readOnlyReason\?: string \| undefined/)
  assert.match(stream, /disabled=\{readOnlyReason !== undefined\}/)
  assert.match(stream, /data-disabled-reason=\{readOnlyReason\}/)
})

test('the conversation list reads ChatSummary.readOnly: tag, rename and delete disabled', () => {
  const list = read('src/renderer/src/agent-chat-list.tsx')
  assert.match(list, /chat\.readOnly === true \? ` · \$\{readOnlyTag\(language\)\}` : ''/)
  const rename = list.slice(list.indexOf("t('agent.rename')") - 500, list.indexOf("t('agent.rename')"))
  assert.match(rename, /disabled=\{chat\.readOnly === true\}/, 'rename must be disabled for a read-only row')
  assert.match(rename, /data-disabled-reason=\{chat\.readOnly === true \? readOnlyNotice\(language\) : undefined\}/)
  const remove = list.slice(list.indexOf("t('agent.delete')") - 500, list.indexOf("t('agent.delete')"))
  assert.match(remove, /disabled=\{chat\.readOnly === true\}/, 'delete must be disabled for a read-only row')
  assert.match(remove, /data-disabled-reason=\{chat\.readOnly === true \? readOnlyNotice\(language\) : undefined\}/)
})

test('the stylesheet carries the notice rule and a disabled textarea colour', () => {
  const css = read('src/renderer/src/styles.css')
  assert.match(css, /\.agent-readonly-note\s*\{[^}]*color:\s*var\(--ink-muted\)/)
  assert.match(css, /\.composer textarea:disabled\s*\{[^}]*color:\s*var\(--ink-faint\)/)
})

test('effortLabel moved to engine-label keeps the lookup and the unknown fallback', () => {
  const t = (key: string): string => `[${key}]`
  assert.equal(effortLabel('high', t), '[effort.high]')
  assert.equal(effortLabel('turbo', t), 'turbo')
})
