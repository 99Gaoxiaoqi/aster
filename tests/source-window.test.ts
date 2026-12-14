/**
 * @kind contract
 *
 * The extractor itself. Every wiring assertion in `agent-wiring.test.ts` trusts what this returns, so the
 * ways it can be wrong are tested here rather than discovered as a green run over a window that shrank:
 * a nested block must not end the body, an arrow function assigned to a const must still be found, a missing
 * signature must throw instead of returning the whole file, and a window under its floor must fail.
 *
 * The second half is `codeOnly`. It exists so a wiring assertion can ask what a window *does* rather than what
 * it *says* - a commented-out call satisfies `includes(...)`, and commenting out a call while trying a
 * temporary return value is the most ordinary half-finished state there is.
 *
 * Its three rules are each a lesson from a real line, and each has a case below: a block comment opens only at
 * the start of a line (opening it anywhere ate character classes like `/[\^/*]/` and strings like `'://*.'`
 * and took thirty real lines with them), a whole-line `//` goes, and a trailing `//` goes only outside quotes
 * and never over an escape (`'aster://newtab'`, `replace(/^\//, '')`). The last rule is what closes
 * `return null // return tabIdOfWebContents(...)`, which used to satisfy every wiring assertion in this tree.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { bodyOf, codeOnly, lineOf } from './support/source-window.js'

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

test('codeOnly drops a whole line commented out, so what is left is the code that runs', () => {
  const window = ['  // return tabIdOfWebContents(this.tabs, contentsId)', '  return null'].join('\n')
  assert.equal(codeOnly(window), '  return null')
  assert.equal(codeOnly(window).includes('return tabIdOfWebContents('), false, 'the commented call satisfied includes')
})

test('codeOnly drops a trailing comment, the shape that used to satisfy every wiring assertion', () => {
  const window = '  return null // return tabIdOfWebContents(this.tabs, contentsId)'
  assert.equal(codeOnly(window), '  return null')
  assert.equal(
    codeOnly(window).includes('return tabIdOfWebContents(this.tabs, contentsId)'),
    false,
    'a trailing comment still carried the asserted text into the window'
  )
})

test('codeOnly does not strip at a `//` inside a string literal', () => {
  const window = "  const url = 'aster://newtab'"
  assert.equal(codeOnly(window), window)
})

test('codeOnly does not strip at the slash that closes a regular expression', () => {
  // `replace(/^\//, '')` reads as backslash-slash (an escape) then slash (the delimiter). A quote-blind scan
  // cuts here and the call disappears from every window that contains it.
  const window = String.raw`  replace(/^\//, '')`
  assert.equal(codeOnly(window), window)
})

test('codeOnly removes a block comment spanning several lines as one block', () => {
  const window = ['  /*', '   * return wakeForTab(id)', '   */', '  return []'].join('\n')
  assert.equal(codeOnly(window), '  return []')
})

test('codeOnly does not open a block at a `/*` inside a character class', () => {
  // Measured on src/main/adblock.ts:139. Opening here deleted 139-168 - a shortened window, which is the
  // failure with no reading attached: a `false` assertion over it passes.
  const window = '  anchor.search(/[^/*]/)'
  assert.equal(codeOnly(window), window)
})

test('codeOnly does not open a block at a `/*` inside a string', () => {
  // Measured on src/agent/external-permissions.ts:151. Same shape, same thirty lines.
  const window = ["  const marker = '://*.'", '  next()'].join('\n')
  assert.equal(codeOnly(window), window)
})
