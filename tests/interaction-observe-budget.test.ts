/**
 * @kind behavior
 *
 * One `observe` must fit inside one tool result. On a real LCSC page `format:'dom'` at limit 200 serialised
 * to 43 KB, the round budget cut the newest result to 801 characters, and the model received a JSON that
 * no longer closed and carried no references - it could not act on anything it had just been told.
 *
 * The two rules here are: a default that cannot exceed the budget on its own, and a trim that says what to
 * do next. Injection: count `DOM_DEFAULT_LIMIT` back up to 200 => the first test fails with the real sizes;
 * delete the warning => the second fails, while the trim still happens.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import {
  ARIA_DEFAULT_LIMIT,
  DOM_DEFAULT_LIMIT,
  OBSERVE_CHAR_BUDGET,
  withinListBudget,
  type ObserveNode
} from '../src/main/interaction/session.js'

const node = (index: number, className?: string): ObserveNode => ({
  ref: `r${index}`,
  name: `Control number ${index} with a name of a realistic length`,
  role: 'button',
  tag: 'button',
  state: ['disabled'],
  disabled: false,
  value: 'a value of some length',
  id: `control-${index}`,
  type: 'button',
  ...(className === undefined ? {} : { className })
})

test('the dom default cannot exceed the per-tool budget by itself', () => {
  // 40 nodes at this shape are ~9 KB, which the round budget (40 KB) leaves room for. The old default of
  // 200 was 43 KB on a real page - larger than the entire round.
  const set = Array.from({ length: DOM_DEFAULT_LIMIT }, (_, index) => node(index))
  const size = JSON.stringify(set).length
  assert.ok(size < OBSERVE_CHAR_BUDGET, `dom default serialises to ${size} chars`)
  assert.ok(DOM_DEFAULT_LIMIT < 200, 'dom must not default to the full page')
  assert.equal(ARIA_DEFAULT_LIMIT, 80, 'aria keeps its own default')
})

test('an oversized list is trimmed instead of being cut by the round budget', () => {
  const many = Array.from({ length: 400 }, (_, index) => node(index, 'x'.repeat(80)))
  const kept = withinListBudget(many)
  assert.ok(kept.length > 0 && kept.length < many.length)
  assert.ok(JSON.stringify(kept).length <= OBSERVE_CHAR_BUDGET)
  // Order is kept: the first controls a person sees are the ones that survive.
  assert.equal(kept[0]?.ref, 'r0')
})

test('a list that fits is returned untouched', () => {
  const few = [node(0), node(1)]
  assert.deepEqual(withinListBudget(few), few)
})

test('the guidance is front-loaded, because the cut takes the tail', () => {
  // The budget keeps the first 800 characters of the newest result. `warnings` is serialised last and
  // `nodes` after `lines`, so a notice placed there is exactly what gets cut. The first line is not.
  const source = readFileSync(path.join(String(process.env.ASTER_REPO_ROOT), 'src/main/interaction/session.ts'), 'utf8')
  assert.match(source, /lines: notice === null \? kept\.map\(readable\) : \[notice, \.\.\.kept\.map\(readable\)\]/)
})
