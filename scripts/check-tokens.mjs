/**
 * Check the stylesheet against the alignment rules agreed for the Kaze pass.
 *
 *   node scripts/check-tokens.mjs            # human report, exit 1 on violation
 *   node scripts/check-tokens.mjs --json     # machine report on stdout
 *   node scripts/check-tokens.mjs --file x   # check another file
 *
 * The three rules, and what each is really guarding:
 *
 *   1. Colour literals live only in custom properties (`--token: #123`). Anywhere else
 *      - background, border, box-shadow, fill - a colour must arrive through `var()`.
 *      The point is not purity: it is that a colour written in twenty places cannot be
 *      changed in one, and "the palette drifted" becomes undetectable.
 *
 *   2. font-size is one of six steps. A thirteenth size is not a bug by itself; it is
 *      how a scale stops being a scale.
 *
 *   3. border-radius is one of five steps, plus circles (`50%`) and the handful of
 *      pills listed below. Pills are registered, not discovered: a new 999px fails until
 *      somebody adds it here, so "this one is also a pill" is a decision, not a typo.
 *
 * Exit codes: 0 clean, 1 violations, 2 the check could not be performed.
 */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const DEFAULT_FILE = path.join(ROOT, 'src', 'renderer', 'src', 'styles.css')

/** The six steps the type scale is allowed to use. */
export const FONT_STEPS = ['12px', '13px', '14px', '15px', '22px', '32px']

/** The five steps the corner scale is allowed to use. */
export const RADIUS_STEPS = ['2px', '4px', '6px', '8px', '12px']

/**
 * Selectors allowed to carry a pill radius. Registered on purpose: adding a selector is
 * a design decision that should be visible in a diff, not a number that sneaks in.
 */
export const PILL_SELECTORS = [
  '.agent-toggle',
  '.permission-kind',
  '::-webkit-scrollbar-thumb',
]

/** Words that name a colour role rather than a colour value. */
const COLOUR_KEYWORDS = ['transparent', 'currentcolor', 'inherit', 'initial', 'unset', 'revert', 'none', 'auto']

/** CSS colour functions and literals that must not appear outside a custom property. */
const COLOUR_PATTERNS = [
  { name: 'hex', re: /#[0-9a-fA-F]{3,8}\b/g },
  { name: 'rgb()', re: /\brgba?\(/g },
  { name: 'hsl()', re: /\bhsla?\(/g },
  { name: 'hwb()', re: /\bhwb\(/g },
  { name: 'lab()', re: /\blab\(/g },
  { name: 'lch()', re: /\blch\(/g },
  { name: 'oklab()', re: /\boklab\(/g },
  { name: 'oklch()', re: /\boklch\(/g },
  { name: 'color()', re: /\bcolor\(/g },
]

const NAMED_COLOURS = [
  'white', 'black', 'red', 'green', 'blue', 'gray', 'grey', 'silver', 'yellow',
  'orange', 'purple', 'pink', 'brown', 'navy', 'teal', 'olive', 'maroon', 'lime',
  'aqua', 'fuchsia', 'gold', 'beige', 'ivory', 'khaki', 'salmon', 'coral', 'crimson',
]

const namedColourPattern = new RegExp(`(?<![\\w-])(${NAMED_COLOURS.join('|')})(?![\\w-])`, 'gi')

/** Replace comments with spaces, keeping every newline so line numbers survive. */
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, (match) => match.replace(/[^\n]/g, ' '))

/**
 * Every `property: value` inside a block, with the selector that owns it and the line
 * the value starts on. Nested blocks are not a thing in this stylesheet; if one appears
 * the declaration regex simply never sees it, which the surface count below will expose.
 */
export const declarations = (css) => {
  const text = stripComments(css)
  const out = []
  const blockRe = /([^{}]+)\{([^{}]*)\}/g
  let block
  while ((block = blockRe.exec(text)) !== null) {
    const selector = block[1].trim().replace(/\s+/g, ' ')
    const bodyStart = block.index + block[0].indexOf('{') + 1
    const body = block[2]
    const declRe = /([-\w]+)\s*:\s*([^;]+)(?:;|$)/g
    let decl
    while ((decl = declRe.exec(body)) !== null) {
      const offset = bodyStart + decl.index + decl[0].indexOf(':') + 1
      const line = text.slice(0, offset).split('\n').length
      out.push({
        selector,
        property: decl[1].trim(),
        value: decl[2].trim().replace(/\s+/g, ' '),
        line,
      })
    }
  }
  return out
}

const valueTokens = (value) =>
  value
    .replace(/\([^()]*\)/g, (inner) => inner) // keep function arguments in view
    .split(/[\s,]+/)
    .map((token) => token.trim())
    .filter(Boolean)

/**
 * Custom properties, by name, so a `var(--radius)` usage can be judged by the value the
 * token actually holds. Without this the rules would only see `var(...)` and either pass
 * everything (blind) or fail everything (wrong).
 */
export const tokenValues = (css) => {
  const tokens = new Map()
  for (const decl of declarations(css)) {
    if (decl.property.startsWith('--')) tokens.set(decl.property, decl.value)
  }
  return tokens
}

/**
 * Resolve `var(--x)` (and a fallback, if given) down to a value. Returns null when the
 * token does not exist, which is itself a finding: a misspelled token silently renders as
 * nothing in CSS, but here it fails. Depth-limited so a cycle cannot hang the check.
 */
export const resolveValue = (value, tokens, depth = 0) => {
  if (depth > 8) return null
  const single = /^var\(\s*(--[-\w]+)\s*(?:,\s*([^)]+))?\)$/.exec(value.trim())
  if (!single) return value.trim()
  const [, name, fallback] = single
  if (tokens.has(name)) {
    const resolved = resolveValue(tokens.get(name), tokens, depth + 1)
    if (resolved === null) return null
    return resolved
  }
  if (fallback !== undefined) return resolveValue(fallback, tokens, depth + 1)
  return null
}

export const colourLiteralsIn = (value) => {
  const found = []
  for (const { name, re } of COLOUR_PATTERNS) {
    re.lastIndex = 0
    for (const match of value.matchAll(re)) found.push({ kind: name, text: match[0] })
  }
  for (const match of value.matchAll(namedColourPattern)) {
    if (!COLOUR_KEYWORDS.includes(match[1].toLowerCase())) found.push({ kind: 'named', text: match[0] })
  }
  return found
}

/**
 * Return every violation in `css`. Pure: no filesystem access, so a test can feed it a
 * planted fault and check that it is caught - a checker that only ever passes is worse
 * than no checker.
 */
export const checkCss = (css) => {
  const decls = declarations(css)
  const tokens = tokenValues(css)
  const violations = []

  /** Push one violation for a value that resolved to nothing, or return its value. */
  const resolvedOrReport = (decl, kind) => {
    const resolved = resolveValue(decl.value, tokens)
    if (resolved === null) {
      violations.push({
        rule: `${kind}-step`,
        line: decl.line,
        selector: decl.selector,
        property: decl.property,
        value: decl.value,
        detail: `${kind} uses a token that is not defined; a misspelled token renders as nothing`,
      })
    }
    return resolved
  }

  for (const decl of decls) {
    const isTokenDefinition = decl.property.startsWith('--')

    if (!isTokenDefinition) {
      for (const literal of colourLiteralsIn(decl.value)) {
        violations.push({
          rule: 'colour-literal',
          line: decl.line,
          selector: decl.selector,
          property: decl.property,
          value: decl.value,
          detail: `${literal.kind} colour outside a custom property; define it on --* and use var()`,
        })
      }
    }

    if (decl.property === 'font-size') {
      const resolved = resolvedOrReport(decl, 'font')
      if (resolved !== null) {
        for (const token of valueTokens(resolved)) {
          if (!FONT_STEPS.includes(token) && !['0', 'inherit'].includes(token)) {
            violations.push({
              rule: 'font-step',
              line: decl.line,
              selector: decl.selector,
              property: decl.property,
              value: decl.value,
              detail: `font-size ${token} is not one of ${FONT_STEPS.join(' / ')}`,
            })
          }
        }
      }
    }

    if (/^border(-(top|right|bottom|left))?-radius$/.test(decl.property)) {
      if (isTokenDefinition) continue // the definition itself is checked below, on use
      const resolved = resolvedOrReport(decl, 'radius')
      if (resolved === null) continue
      const pillAllowed = PILL_SELECTORS.some((selector) => decl.selector.includes(selector))
      for (const token of valueTokens(resolved)) {
        if (RADIUS_STEPS.includes(token) || token === '0' || token === '50%') continue
        if (token === '999px' && pillAllowed) continue
        violations.push({
          rule: 'radius-step',
          line: decl.line,
          selector: decl.selector,
          property: decl.property,
          value: decl.value,
          detail:
            token === '999px'
              ? 'pill radius on a selector that is not a registered pill (see PILL_SELECTORS)'
              : `border-radius ${token} is not one of ${RADIUS_STEPS.join(' / ')}`,
        })
      }
    }
  }

  return { violations, scanned: decls.length }
}

const format = (file, v) =>
  `${file}:${v.line}: ${v.selector} { ${v.property}: ${v.value} } - ${v.detail}`

const main = () => {
  const argv = process.argv.slice(2)
  const asJson = argv.includes('--json')
  const fileIndex = argv.indexOf('--file')
  const target = fileIndex >= 0 && argv[fileIndex + 1] ? path.resolve(argv[fileIndex + 1]) : DEFAULT_FILE
  const relative = path.relative(ROOT, target).replaceAll(path.sep, '/')

  if (!existsSync(target)) {
    console.error(`check-tokens: cannot read ${target}`)
    process.exit(2)
  }

  let css
  try {
    css = readFileSync(target, 'utf8')
  } catch (error) {
    console.error(`check-tokens: cannot read ${target} (${error.message})`)
    process.exit(2)
  }

  // A file that parsed into nothing is a broken check, not a clean stylesheet.
  const SURFACE_FLOOR = 100
  const { violations, scanned } = checkCss(css)
  if (scanned < SURFACE_FLOOR) {
    console.error(
      `check-tokens: only ${scanned} declarations found in ${relative}; a check that reads almost nothing must not pass`,
    )
    process.exit(2)
  }

  const byRule = violations.reduce((acc, v) => ({ ...acc, [v.rule]: (acc[v.rule] ?? 0) + 1 }), {})

  if (asJson) {
    console.log(JSON.stringify({ file: relative, scanned, violations: violations.length, byRule, items: violations }, null, 2))
  } else {
    for (const violation of violations) console.log(format(relative, violation))
    console.log('')
    console.log(
      `${relative}: ${violations.length} violation(s) across ${scanned} declarations` +
        (violations.length ? ` (${Object.entries(byRule).map(([k, n]) => `${k} ${n}`).join(', ')})` : ''),
    )
  }

  process.exit(violations.length ? 1 : 0)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
