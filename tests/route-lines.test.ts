/**
 * @kind detection
 *
 * The route-table syntax, which is the one place in settings where a person types something a machine
 * has to read. Two failure modes matter and both are silent in production: a line that is accepted but
 * never matches, and a line that is dropped without saying so. The parser refuses rather than guesses,
 * and the tests carry the refusals as well as the acceptances.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { formatRouteLine, parseRouteLine } from '../src/renderer/src/route-lines.js'

test('an external rule is one line with an arrow and a keyword', () => {
  const parsed = parseRouteLine('^https?://ads\\.example\\.com/ -> external')
  assert.deepEqual(parsed, { rule: { pattern: '^https?://ads\\.example\\.com/', kind: 'external' } })
})

test('a rewrite rule carries its target', () => {
  const parsed = parseRouteLine('^https://old\\.example/ -> rewrite:https://new.example/$1')
  assert.deepEqual(parsed, {
    rule: { pattern: '^https://old\\.example/', kind: 'rewrite', target: 'https://new.example/$1' }
  })
})

test('a blank line and a comment are skipped rather than refused', () => {
  assert.deepEqual(parseRouteLine(''), {})
  assert.deepEqual(parseRouteLine('   '), {})
  assert.deepEqual(parseRouteLine('# 这是我明天要改的规则'), {})
})

test('every malformed line says what is wrong with it', () => {
  // Codes, not sentences. The old form matched /缺少 "->"/, which passes on any sentence containing
  // those characters - including one whose meaning had been inverted. A code fails the moment the
  // meaning changes, and it does not pin the language the user happens to read.
  const cases: Array<[string, string]> = [
    ['^https://x/', 'missingArrow'],
    [' -> external', 'emptyPattern'],
    ['^https://x/ -> external-ish', 'unknownTarget'],
    ['^https://x/ -> rewrite:', 'emptyRewriteTarget']
  ]
  for (const [line, expected] of cases) {
    const parsed = parseRouteLine(line)
    assert.equal(parsed.rule, undefined, `accepted: ${line}`)
    assert.ok(parsed.error !== undefined, `no error for: ${line}`)
    assert.equal(parsed.error.code, expected, `wrong code for: ${line}`)
  }
})

test('a refusal carries the text the message needs, so the sentence is not half-empty', () => {
  const missingArrow = parseRouteLine('  ^https://x/  ')
  assert.deepEqual(missingArrow.error, { code: 'missingArrow', line: '^https://x/' })

  const unknown = parseRouteLine('^https://x/ -> external-ish')
  assert.deepEqual(unknown.error, { code: 'unknownTarget', received: 'external-ish' })

  // The two wordless refusals carry no payload at all - adding one later would be a shape change
  // somebody has to notice, not something a field can quietly acquire.
  assert.deepEqual(parseRouteLine(' -> external').error, { code: 'emptyPattern' })
  assert.deepEqual(parseRouteLine('^https://x/ -> rewrite:').error, { code: 'emptyRewriteTarget' })
})

test('a rule round-trips through the text form unchanged', () => {
  const rules = [
    { pattern: '^https://old\\.example/', kind: 'rewrite' as const, target: 'https://new.example/$1' },
    { pattern: '^https?://ads\\.example\\.com/', kind: 'external' as const }
  ]
  for (const rule of rules) {
    assert.deepEqual(parseRouteLine(formatRouteLine(rule)), { rule })
  }
})

test('whitespace around the arrow and the target does not change the rule', () => {
  const parsed = parseRouteLine('   ^https://x/    ->    rewrite:  https://y/   ')
  assert.deepEqual(parsed, { rule: { pattern: '^https://x/', kind: 'rewrite', target: 'https://y/' } })
})
