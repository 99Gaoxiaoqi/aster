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
import { createRequire } from 'node:module'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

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
export const codeOnly = (text: string): string => shared.codeOnly(text)

/*
 * One implementation, two callers. The rules are the ones described above; the code that applies them lives in
 * `scripts/lib/code-only.cjs`, because `scripts/segments.mjs` has to strip comments as well and cannot import a
 * `.ts` file: tests are compiled into a temporary directory (`os.tmpdir()`), so a relative import would point
 * outside the tree, and `allowJs` on `tsconfig.test.json` would change module resolution for twenty-odd files.
 * A CommonJS module is reachable synchronously from both sides through `createRequire`, with no config change.
 *
 * Resolved from `ASTER_REPO_ROOT`, which the runner sets to the tree under test; `process.cwd()` is the fallback
 * for a hand-run `node --test`. If the file is missing this throws at import time rather than quietly returning
 * the input unchanged - a stripper that silently does nothing is the failure this helper exists to prevent.
 */
const shared = (() => {
  const root = process.env.ASTER_REPO_ROOT ?? process.cwd()
  const requireFrom = createRequire(pathToFileURL(path.join(root, 'package.json')))
  return requireFrom(path.join(root, 'scripts', 'lib', 'code-only.cjs')) as {
    codeOnly: (text: string) => string
  }
})()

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
