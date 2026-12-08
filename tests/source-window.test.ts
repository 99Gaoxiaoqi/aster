/**
 * @kind contract
 *
 * The extractor itself. Every wiring assertion in `agent-wiring.test.ts` trusts what this returns, so the
 * ways it can be wrong are tested here rather than discovered as a green run over a window that shrank:
 * a nested block must not end the body, an arrow function assigned to a const must still be found, a missing
 * signature must throw instead of returning the whole file, and a window under its floor must fail.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { bodyOf, lineOf } from './support/source-window.js'

const NESTED = [
  'function outer(id: string): void {',
  '  if (id) {',
  '    run(id)',
  '  }',
  '  finish()',
  '}',
  'function next(): void { other() }',
  ''
].join('\n')

test('a nested block does not end the body, and the next function is not in it', () => {
  const body = bodyOf(NESTED, 'function outer(id: string): void {', 10)
  assert.ok(body.includes('run(id)'))
  assert.ok(body.includes('finish()'), 'the body must continue past the inner block')
  assert.ok(!body.includes('function next'), 'the body stops at its own closing brace')
  assert.ok(body.endsWith('\n}'))
})

test('an arrow function assigned to a const is found the same way', () => {
  const source = ['const arrow = async (x: number) => {', '  await go(x)', '}', ''].join('\n')
  const body = bodyOf(source, 'const arrow = async (', 10)
  assert.ok(body.includes('await go(x)'))
})

test('a signature that is not there throws instead of handing back the whole file', () => {
  assert.throws(() => bodyOf(NESTED, 'function absent(): void {', 10), /missing signature/)
})

test('a window under its floor fails, which is the only failure that means "too small"', () => {
  // The mutation the review asks for: raise the floor past the real size and the extractor must refuse.
  assert.throws(() => bodyOf(NESTED, 'function outer(id: string): void {', 100_000), /under the 100000 this call needs/)
})

test('one line means one line, and it carries its own floor', () => {
  const source = ['const TIMEOUT = 60_000', 'const OTHER = 1', ''].join('\n')
  assert.equal(lineOf(source, 'const TIMEOUT =', 10), 'const TIMEOUT = 60_000')
  assert.throws(() => lineOf(source, 'const TIMEOUT =', 100), /came out \d+ chars: the line is not there/)
})
