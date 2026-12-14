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
 * Three rules, each one taken from a real line in this tree:
 *
 * - a block comment opens only at the start of a line. Opening it anywhere cut `anchor.search(/[^/*]/)` and
 *   `const marker = '://*.'` - a character class and a string - and took thirty lines of real code with them.
 *   A shortened window is the failure with no reading attached: `assert.equal(x, false)` over it passes.
 * - a whole-line `//` goes.
 * - a trailing `//` goes too, but only outside quotes and only when the character before it is not a
 *   backslash. `'aster://newtab'` is a string; in `replace(/^\//, '')` the two slashes are an escape and a
 *   regex delimiter, and cutting there leaves `/^\` - a shortened line rather than a commented-out one.
 *   This is why `return null // return tabIdOf...` no longer survives.
 *
 * How many lines the backslash condition is worth, measured on 8633964 in this tree - the way the number was
 * taken is part of the number: `src/` and `scripts/`, every `.ts`/`.tsx`/`.mts` except `*.test.ts`, whole-line
 * `//` and block-comment lines skipped, only the first `//` outside quotes on each line considered:
 *
 *     lines a trailing-stripper would cut   107
 *     of those, the `//` is a `\/` + `/`     49   (`/^https?:\/\//i.test(url)` and 48 siblings)
 *     the rest, ordinary trailing comments   58
 *
 * Re-measure before changing the condition: the 49 are regex literals, and without that condition this rule
 * would shorten fifty lines that nothing else in this repository would report.
 *
 * Not handled: a JSX comment (`{/* ... *\/}`), which starts with `{` and is neither shape above. A mount is
 * asserted as a whole line instead - see `effectiveLines`.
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
    const code = line.slice(0, commentAt(line))
    if (code.trim() !== '') kept.push(code.trimEnd())
  }
  return kept.join('\n')
}

const BACKSLASH = String.fromCharCode(92)

/**
 * Where a `//` comment starts on this line, or the line's length when there is none.
 *
 * Two conditions, both measured: the `//` must be outside a quote, and the character before it must not be a
 * backslash. Without the second one, the 49 lines in this tree that carry a regular expression such as
 * `/^\//` or `/^https?:\/\//` lose their tail - `/^\` is what is left of `replace(/^\//, '')`.
 */
const commentAt = (line: string): number => {
  let quote: string | null = null
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index]
    if (quote !== null) {
      if (character === BACKSLASH) index += 1
      else if (character === quote) quote = null
      continue
    }
    if (character === "'" || character === '"' || character === '`') {
      quote = character
      continue
    }
    if (character === '/' && line[index + 1] === '/' && line[index - 1] !== BACKSLASH) return index
  }
  return line.length
}

/**
 * The lines of a window that do something: every line trimmed, blank lines dropped. Run it after `codeOnly`.
 *
 * `includes` answers "did this text appear in the window", and a mount in a `.tsx` file is the case that
 * needs more: the way to comment a component out is `{\/* <FindBar /> *\/}`, one line, starting with `{` -
 * neither a `//` nor a `/*` at the start, so `codeOnly` leaves it. The mount is still a line of its own, so
 * ask for the line: `effectiveLines(chrome).includes('<SpacesBar />')` is false for the commented-out form and
 * true for the real one, at any indentation.
 *
 * Sound only where the answer *should* be exactly these lines - a one-line hand-off, a mount, an import. A
 * long body still uses `codeOnly` with `includes`.
 */
export const effectiveLines = (text: string): string[] =>
  text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== '')
