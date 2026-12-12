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
import { engineReasonSentence } from '../src/renderer/src/copy/engine-status.js'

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
