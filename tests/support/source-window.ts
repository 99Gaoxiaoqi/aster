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
 * - every window carries a floor, `minChars`, because that is the only assertion here that can fail *only*
 *   because the window got smaller. A `doesNotMatch` over a truncated window passes for the wrong reason,
 *   and that is indistinguishable from an extractor that works.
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
