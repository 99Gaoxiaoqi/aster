/**
 * @kind detection
 *
 * The engine list's "why it cannot run" column holds the engine's own words - except for the two runners
 * that ship inside this app, where the words were always ours, in English, in a Chinese window.
 *
 * The card's four criteria, and the one that matters most is the negative one: the fix must not localise
 * the CLI rows. `claude --version exited with 1 after 111 ms` is a fact with a live number in it, and
 * translating it would replace the engine's account with ours - so "everything is localised now" is a
 * failure, not a win.
 *
 *   data      our rows carry `reasonCode`, CLI rows carry `reason` and no code
 *   copy      each code reads in both languages, and differently
 *   panel     the row asks the code first and prints the CLI's string untouched when there is none
 *   negative  putting our code in the `reason` field again has to be visible as a failure
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { DIRECT_ENGINE, PI_ENGINE, engineCatalog } from '../src/shared/engines.js'
import { engineSettingsRows } from '../src/shared/engine-settings.js'
import { engineReasonSentence, engineReasonSourceLabel } from '../src/renderer/src/copy/engine-status.js'

const ROOT = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const read = (relative: string): string => readFileSync(join(ROOT, relative), 'utf8')

const facts = (over: Partial<Parameters<typeof engineCatalog>[0]> = {}): Parameters<typeof engineCatalog>[0] => ({
  model: 'gpt-4.1-mini',
  hasKey: false,
  supportsImages: true,
  piAvailable: true,
  cli: [
    {
      id: 'claude-code',
      name: 'Claude Code',
      available: false,
      reason: 'claude --version exited with 1 after 111 ms',
      models: []
    }
  ],
  ...over
})

test('our runners name a reason code; a CLI keeps its own words and no code', () => {
  const rows = engineCatalog(facts())
  const pi = rows.find((row) => row.id === PI_ENGINE)
  const direct = rows.find((row) => row.id === DIRECT_ENGINE)
  assert.equal(pi?.reasonCode, 'needs-config', 'the in-app runner still carries an English sentence')
  assert.equal(direct?.reasonCode, 'needs-config')
  assert.equal(pi?.reason, undefined, 'both fields would be two answers to one question')

  // An unusable CLI is not in the catalog at all; it reaches the list through the separate channel and
  // its sentence must arrive at the row untouched, milliseconds included.
  const settings = engineSettingsRows({
    engines: rows,
    unavailableEngines: [{ id: 'claude-code', name: 'Claude Code', reason: 'claude --version exited with 1 after 111 ms' }]
  })
  const cli = settings.find((row) => row.id === 'claude-code')
  assert.equal(cli?.reason, 'claude --version exited with 1 after 111 ms', 'the CLI sentence was rewritten')
  assert.equal(cli?.reasonCode, undefined, 'a CLI reason is not a code we own')
  // The code has to survive into the row the panel actually renders, or the renderer's branch is dead.
  assert.equal(settings.find((row) => row.id === PI_ENGINE)?.reasonCode, 'needs-config', 'the code stopped at the catalog')
  assert.equal(settings.find((row) => row.id === PI_ENGINE)?.reason, undefined)
})

test('each code reads in both languages, and the two are not the same string', () => {
  for (const code of ['needs-config', 'runtime-missing'] as const) {
    const zh = engineReasonSentence(code, 'zh-CN')
    const en = engineReasonSentence(code, 'en')
    assert.ok(zh.length > 0 && en.length > 0)
    assert.notEqual(zh, en, `${code} has one sentence for two languages`)
    // The Chinese window must not get our English sentence back - that is the bug this card names.
    assert.match(zh, /[\u4e00-\u9fff]/, `${code} is not Chinese in the Chinese window`)
  }
  assert.notEqual(engineReasonSentence('needs-config', 'zh-CN'), engineReasonSentence('runtime-missing', 'zh-CN'))
})

test('the row asks the code first, and prints a CLI string unchanged when there is none', () => {
  const panel = read('src/renderer/src/agent-engines-settings.tsx')
  assert.match(panel, /row\.reasonCode !== undefined \? engineReasonSentence\(row\.reasonCode, language\) : \(row\.reason \?\? ''\)/, 'the column stopped telling the two sources apart')
  assert.match(panel, /reasonOf\(row\) !== ''/, 'the row renders from the split instead of the raw field')
  // Nothing may translate a CLI reason: the string has to reach the DOM as it arrived.
  assert.ok(!/engineReasonSentence\([^)]*row\.reason\b/.test(panel), 'a CLI reason was passed through our sentences')
})

test('the column says who spoke: our sentence plain, the engine words labelled and monospaced', () => {
  const panel = read('src/renderer/src/agent-engines-settings.tsx')
  // Data alone is not enough: two grey lines, one ours and one the engine's, indistinguishable on screen
  // is the bug this card was opened for. The element has to carry which of the two it is, and a CLI row
  // has to name the engine in this window's language.
  assert.match(
    panel,
    /data-source=\{row\.reasonCode !== undefined \? 'app' : 'engine'\}/,
    "the reason line does not say whether the words are ours or the engine's"
  )
  assert.match(panel, /engineReasonSourceLabel\(language\)/, 'a CLI reason is printed without saying the engine said it')
  assert.match(panel, /\{reasonOf\(row\)\}/, 'the engine string no longer reaches the screen as one untouched text node')

  // The label is not decoration: the engine line is set in monospace, our copy is not. Asserting the rule
  // exists keeps "they look different" from silently becoming a promise with no CSS behind it.
  const css = read('src/renderer/src/styles.css')
  assert.match(
    css,
    /\.engine-settings-reason\[data-source='engine'\]\s*\{[^}]*font-family:\s*ui-monospace/,
    'the engine line is styled like our copy, which is exactly what the card complained about'
  )
  assert.notEqual(engineReasonSourceLabel('zh-CN'), engineReasonSourceLabel('en'), 'the label has one language')
  assert.equal(engineReasonSourceLabel('zh-CN'), '引擎')
  assert.equal(engineReasonSourceLabel('en'), 'Engine')
})
