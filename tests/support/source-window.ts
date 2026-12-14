/**
 * Reading a function out of source text, for the wiring assertions.
 *
 * These assertions ask "is this call inside that function", so the window has to be the function - not a
 * number of characters chosen by hand. A fixed budget made a comment decisive once already: `startPrompt`
 * grew by 77 characters and a wiring test went red on main while the lane read green.
 *
 * Two rules, both learned the hard way:
 * - the window ends at the `}` that closes the signature on a line of its own, so nested blocks inside the
 *   body cannot end it early;
 * - every window carries a floor, `minChars`. It is the only assertion here that fails *because* the window
 *   got smaller - but it only catches a gross truncation, one that loses more than about half the body. A cut
 *   inside that margin still passes the floor, and a `doesNotMatch` over it passes for the wrong reason. So the
 *   floor is a backstop, not full coverage.
 *
 * `streamCompletion` is the site where a truncation would slip past a `doesNotMatch`: its two `assert.match`
 * calls sit in the first third of a 2_034 character body, so a window cut after them satisfies both and the
 * `doesNotMatch` over what is left passes for the wrong reason. The floor only catches a cut below 44%. What
 * closes it is the third assertion: the window has to reach the function's last statement. Checked by putting a
 * column-0 `}` inside the body - green before that assertion, red after.
 */
import assert from 'node:assert/strict'

export const bodyOf = (source: string, signature: string, minChars: number): string => {
  const at = source.indexOf(signature)
  assert.ok(at >= 0, `missing signature: ${signature}`)
  const end = source.indexOf('\n}', at)
  assert.ok(end > at, `${signature} does not close on a line of its own, so its body cannot be bounded`)
  const body = source.slice(at, end + 2)
  assert.ok(
    body.length >= minChars,
    `${signature} came out ${body.length} chars, under the ${minChars} this call needs: a closing brace was found too early`
  )
  return body
}

/** One line, for a declaration whose whole meaning is on it. */
export const lineOf = (source: string, signature: string, minChars: number): string => {
  const at = source.indexOf(signature)
  assert.ok(at >= 0, `missing signature: ${signature}`)
  const end = source.indexOf('\n', at)
  const line = source.slice(at, end === -1 ? source.length : end)
  assert.ok(line.length >= minChars, `${signature} came out ${line.length} chars: the line is not there`)
  return line
}

/**
 * The same text with its comments removed, so a window can be asked what it *does* rather than what it says.
 *
 * `bodyOf(...).includes('return wakeForTab(...)')` answers yes for this, which is a class that no longer
 * calls anything:
 *
 *     // return wakeForTab(id, this.tabs, this.pinnedUrls?.() ?? [])
 *     return []
 *
 * Commenting the real line out while trying a temporary return value is the ordinary half-finished state, not
 * an exotic one - test-verification demonstrated it on two files before this helper existed. Every window that
 * is asked "is this code here" should go through this first.
 *
 * Trailing `//` comments are not stripped: a `//` inside a string literal (`'aster://newtab'`) is common in
 * this tree, and cutting there would silently shorten the window. Only whole-line comments and whole block
 * comments go - the two shapes a commented-out statement actually takes.
 */
export const codeOnly = (text: string): string => {
  const kept: string[] = []
  let inBlock = false
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (inBlock) {
      if (trimmed.includes('*/')) inBlock = false
      continue
    }
    if (trimmed.startsWith('/*')) {
      if (!trimmed.includes('*/')) inBlock = true
      continue
    }
    if (trimmed.startsWith('//')) continue
    kept.push(line)
  }
  return kept.join('\n')
}

/**
 * The lines of a window that do something: blank lines dropped, every line trimmed. Run it after `codeOnly`.
 *
 * `includes` answers "did this text appear in the window", and a trailing comment still satisfies it:
 *
 *     return null // return tabIdOfWebContents(this.tabs, contentsId)
 *
 * `codeOnly` does not strip that line, and must not: `'aster://newtab'` is in this tree, and cutting at a `//`
 * inside a string literal silently shortens the window - which is the failure mode with no reading attached.
 *
 * So for a body that should be *nothing but* one hand-off, the assertion asks for the exact lines instead of a
 * substring. That closes the trailing-comment shape without knowing anything about comments or strings, but it
 * is only sound where "this body should be exactly this short" is true. A long body stays with `codeOnly`.
 */
export const effectiveLines = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
