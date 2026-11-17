/**
 * @kind regression
 *
 * A route rule is either stored and able to match, or refused with a reason. The failure this guards is the
 * third possibility, which used to exist: stored, unable to match, and silent. The person who typed it then
 * sees "my rule is ignored" and has no way to tell that from "my rule never applied here".
 *
 * The refusals are asserted by their reason text, not only by `ok: false`: a verdict that says "invalid"
 * without saying which part is wrong is the same silence in a different shape.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { addRoute, validateRouteRule, type RouteRule } from '../src/main/route-rules.js'

test('a valid external rule is accepted, and its target is dropped because the rule never reads it', () => {
  const verdict = validateRouteRule({ pattern: '^https?://ads\\.example\\.com/', kind: 'external', target: 'x' })
  assert.ok('rule' in verdict)
  assert.deepEqual(verdict.rule, { pattern: '^https?://ads\\.example\\.com/', kind: 'external' })
})

test('a valid rewrite rule keeps its target', () => {
  const verdict = validateRouteRule({ pattern: '^https://old/', kind: 'rewrite', target: 'https://new/$1' })
  assert.ok('rule' in verdict)
  assert.deepEqual(verdict.rule, { pattern: '^https://old/', kind: 'rewrite', target: 'https://new/$1' })
})

test('the pattern is checked by compiling it, not by looking at it', () => {
  // Reading this string tells you nothing; only the engine knows. That is why the check compiles.
  const verdict = validateRouteRule({ pattern: 'https://(unclosed', kind: 'external' })
  assert.ok('invalid' in verdict)
  assert.match(verdict.invalid, /不是合法的正则/)

  // A pattern that looks strange but compiles is not refused: refusing it would be inventing a rule the
  // browser does not have.
  assert.ok('rule' in validateRouteRule({ pattern: 'a b c', kind: 'external' }))
})

test('an empty pattern, an unknown kind and a rewrite with no target each say which part is wrong', () => {
  const empty = validateRouteRule({ pattern: '   ', kind: 'external' })
  assert.ok('invalid' in empty)
  assert.match(empty.invalid, /不能为空/)

  const kind = validateRouteRule({ pattern: 'a', kind: 'redirect' })
  assert.ok('invalid' in kind)
  assert.match(kind.invalid, /external 或 rewrite/)

  const noTarget = validateRouteRule({ pattern: 'a', kind: 'rewrite', target: '  ' })
  assert.ok('invalid' in noTarget)
  assert.match(noTarget.invalid, /目标地址/)
})

test('a rule that is not a string at all is refused rather than coerced', () => {
  // The bridge hands over whatever arrived. `String(undefined)` would be "undefined", a legal-looking
  // pattern that matches the literal text - so nothing here goes through String().
  assert.ok('invalid' in validateRouteRule({ pattern: undefined, kind: 'external' }))
  assert.ok('invalid' in validateRouteRule({ pattern: 42, kind: 'external' }))
  // A target on an `external` rule is dropped rather than refused: the rule never reads it, and refusing
  // would mean a caller cannot hand over an object it built generically. (This assertion was wrong first -
  // it expected a refusal - which is the test being corrected to match a deliberate decision, not the
  // decision being bent to match the test.)
  const withTarget = validateRouteRule({ pattern: 'a', kind: 'external', target: 7 })
  assert.ok('rule' in withTarget)
  assert.deepEqual(withTarget.rule, { pattern: 'a', kind: 'external' })
})

test('adding puts the rule last, because the first match wins', () => {
  const current: RouteRule[] = [{ pattern: 'a', kind: 'external' }]
  const result = addRoute(current, { pattern: 'b', kind: 'rewrite', target: 'https://x/' })
  assert.equal(result.ok, true)
  assert.ok(result.ok)
  assert.deepEqual(result.routes.map((rule) => rule.pattern), ['a', 'b'])
  // The input list is untouched: a refusal or an addition must not mutate what the caller handed over.
  assert.deepEqual(current.map((rule) => rule.pattern), ['a'])
})

test('a duplicate pattern is refused, because the second copy could never be reached', () => {
  const current: RouteRule[] = [{ pattern: 'a', kind: 'external' }]
  const result = addRoute(current, { pattern: ' a ', kind: 'external' })
  assert.equal(result.ok, false)
  assert.ok(!result.ok)
  assert.match(result.invalid, /已经有一条/)
})

test('a refusal changes nothing at all', () => {
  const current: RouteRule[] = [{ pattern: 'a', kind: 'external' }]
  const result = addRoute(current, { pattern: 'https://(bad', kind: 'external' })
  assert.equal(result.ok, false)
  assert.deepEqual(current, [{ pattern: 'a', kind: 'external' }])
})
