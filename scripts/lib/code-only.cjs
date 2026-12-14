/**
 * The single comment stripper this repository scans source text with.
 *
 * It lives in `.cjs` because two callers need it and they resolve modules differently: the tests are compiled
 * into a temporary directory outside the tree, so a relative import of a `.ts` beside them would point
 * nowhere, and `scripts/segments.mjs` runs as a plain script. A CommonJS file is reachable synchronously from
 * both through `createRequire`, with no `allowJs` on the whole test build.
 *
 * The rules are documented where they were measured: on `codeOnly` in `tests/support/source-window.ts`, which
 * now re-exports this implementation, so there is one copy and the tests keep their imports unchanged.
 */

const BACKSLASH = String.fromCharCode(92)
const CR = String.fromCharCode(13)
const LF = String.fromCharCode(10)

const linesOf = (text) =>
  text
    .split(CR + LF)
    .join(LF)
    .split(LF)

/** Where a `//` comment starts on this line, or the line's length when there is none. */
const commentAt = (line) => {
  let quote = null
  for (let index = 0; index < line.length; index += 1) {
    const character = line[index]
    if (quote !== null) {
      if (character === BACKSLASH) index += 1
      else if (character === quote) quote = null
      continue
    }
    if (character === '"' || character === "'" || character === '`') {
      quote = character
      continue
    }
    if (character === '/' && line[index + 1] === '/') {
      if (index === 0 || line[index - 1] !== BACKSLASH) return index
    }
  }
  return line.length
}

const codeOnly = (text) => {
  const kept = []
  let inBlock = false
  for (const line of linesOf(text)) {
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
  return kept.join(LF)
}

/**
 * The same stripping, but the line count is preserved: a line that was only a comment becomes empty instead
 * of disappearing. `scripts/segments.mjs` reports line numbers, so a helper that moved them would make its
 * numbers wrong while still looking plausible.
 */
const strippedLines = (text) => {
  const out = []
  let inBlock = false
  for (const line of linesOf(text)) {
    const trimmed = line.trim()
    if (inBlock) {
      if (trimmed.includes('*/')) inBlock = false
      out.push('')
      continue
    }
    if (trimmed.startsWith('/*')) {
      if (!trimmed.includes('*/')) inBlock = true
      out.push('')
      continue
    }
    out.push(line.slice(0, commentAt(line)))
  }
  return out
}

module.exports = { codeOnly, commentAt, strippedLines }
