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
 * `streamCompletion` is the one site where a truncation would slip past a `doesNotMatch`, and what saves it is
 * geometry rather than this floor: both of its `assert.match` calls sit in the last 385 characters of a 1_983
 * character body, and the floor is 44% of it - so a window small enough to lose them is already red. Move one of
 * those matches up to the head of the function and that stops being true: the window could then be cut after the
 * match and before the `doesNotMatch` evidence, and pass. That was checked by injecting a decoy signature and
 * watching the suite fail (it failed on the missing match, as the geometry says it would).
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
