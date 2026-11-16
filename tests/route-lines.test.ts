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
  const cases: Array<[string, RegExp]> = [
    ['^https://x/', /缺少 "->"/],
    [' -> external', /匹配规则/],
    ['^https://x/ -> external-ish', /右边只能是/],
    ['^https://x/ -> rewrite:', /rewrite 后面要跟目标地址/]
  ]
  for (const [line, expected] of cases) {
    const parsed = parseRouteLine(line)
    assert.equal(parsed.rule, undefined, `accepted: ${line}`)
    assert.ok(parsed.error !== undefined, `no error for: ${line}`)
    assert.match(parsed.error, expected, `wrong error for: ${line} -> ${parsed.error}`)
  }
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
