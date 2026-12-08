/**
 * @kind contract
 *
 * The action table carries its copy in both languages, and the two are not the same sentence twice.
 *
 * #15's defect was a menu that stayed Chinese while the rest of the window was English - a half-translated
 * window, harder to explain than one that is Chinese throughout. `{ zh, en }` per row makes a missing English
 * string a compile error, but it cannot stop "two fields, one copied from the other", which renders fine and
 * reads as an untranslated row. That is what this file measures.
 *
 * An allowlist rather than a blanket inequality: a product name is the same word in both languages, and a gate
 * that forbids that teaches the next person to translate "Aster" into something else just to get green. Every
 * entry must carry the reason it is allowed to match.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { ACTIONS, actionLabel, matchActions } from '../src/shared/actions.js'

/**
 * Rows whose two labels are the same on purpose. Empty today: every row of the table says something in
 * English. An entry here must say why the same word is correct in both languages - "Aster" is a product name,
 * 「活动记录」 is not.
 */
const SAME_IN_BOTH = new Map<string, string>([])

test('every action has copy in both languages, and neither is blank', () => {
  for (const action of ACTIONS) {
    assert.ok(action.label.zh.trim() !== '', `${action.id} has no Chinese label`)
    assert.ok(action.label.en.trim() !== '', `${action.id} has no English label`)
  }
})

test('the English label is a translation, not a copy of the Chinese one', () => {
  const offenders = ACTIONS.filter(
    (action) => action.label.zh === action.label.en && !SAME_IN_BOTH.has(action.id)
  ).map((action) => `${action.id}: "${action.label.en}"`)
  assert.deepEqual(
    offenders,
    [],
    `these rows say the same thing in both languages - translate them, or allow them with a reason:\n  ${offenders.join('\n  ')}`
  )
})

test('a label is read in the requested language', () => {
  const settings = ACTIONS.find((action) => action.id === 'settings:open')
  assert.ok(settings !== undefined)
  assert.equal(actionLabel(settings, 'zh-CN'), '设置')
  assert.equal(actionLabel(settings, 'en'), 'Settings')
})

test('the palette finds a row by either language, so an English reader is not searching in Chinese', () => {
  // `matchActions` reads both labels. Before this it read only the Chinese one, so typing what the row spelled
  // in English found nothing - and the row was English only after #15, which is why the two changes belong
  // together.
  const byEnglish = matchActions('settings').map((action) => action.id)
  assert.ok(byEnglish.includes('settings:open'), `searching "settings" found ${byEnglish.join(', ') || 'nothing'}`)
  const byChinese = matchActions('设置').map((action) => action.id)
  assert.ok(byChinese.includes('settings:open'), 'the Chinese label stopped matching')
})
