/**
 * Check the stylesheet against the alignment rules agreed for the layout pass.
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
 *   2. font-size is one of three steps (12 / 13 / 15), each scaled by --font-scale. A
 *      fourth size is not a bug by itself; it is how a scale stops being a scale. The
 *      internal pages (new tab, history, bookmarks) are separate documents and keep their
 *      display steps (22 / 32) in PAGE_FONT_STEPS - registered, so a UI rule cannot borrow one.
 *
 *   3. border-radius is one of four steps (4 / 8 / 12 / 20), plus circles (`50%`) and the
 *      handful of pills listed below. Pills are registered, not discovered: a new 999px fails
 *      until somebody adds it here, so "this one is also a pill" is a decision, not a typo.
 *
 *   4. box-shadow names --shadow-soft or --shadow-deep. Depth is two decisions per mode, not a
 *      blur radius per rule; each token is one low-strength layer, never a stack of falloffs.
 *      An `inset` bar (a selected row) is a state, not a shadow.
 *
 * Exit codes: 0 clean, 1 violations, 2 the check could not be performed.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, '..')
const DEFAULT_FILE = path.join(ROOT, 'src', 'renderer', 'src', 'styles.css')

/** The three steps the shell's type scale may use, each multiplied by --font-scale. */
export const FONT_STEPS = ['12px', '13px', '15px']

/**
 * Internal pages (new tab, history, bookmarks) are whole documents with their own headings:
 * 22 and 32 are display sizes, not UI steps. They are still gated - as a separate list, so a
 * fourth UI step cannot arrive by borrowing a page's title size.
 */
export const PAGE_FONT_STEPS = ['12px', '13px', '14px', '22px', '32px']

/**
 * The bases a page font-size may be multiplied by `--font-scale`, and nothing else.
 *
 * Two tables, each answering one question. `PAGE_FONT_STEPS` is "what a page may declare as its size";
 * this one is "what may sit under the multiplier". They are separate because the numbers differ: 11
 * (activity's `.badge`) and 15 (reader's `article p` / `article h3` and translate's `.source`) are real
 * bases that were never steps.
 *
 * The values are today's actual set, not a principle: 78 declarations across `src/main` use exactly
 * these eight (11×1 · 12×29 · 13×29 · 14×6 · 15×3 · 16×5 · 22×3 · 32×2). A new base therefore has to be
 * added here - a person's deliberate act, rather than a permissive rule that would let `17px` appear
 * without anything going red.
 *
 * 16 is registered here and **not** in PAGE_FONT_STEPS: the empty state needed to state the 16px it
 * already inherited (the UA default - no `body` rule declares one) in order to scale it, so 16 may be a
 * base but may not become a fifth step. `tests/page-font-form.test.ts` enforces both tables over all of
 * `src/main`; `check-tokens` uses them for the inline blocks it scans.
 *
 * Scope: these two tables cover `Npx` and `calc(Npx * var(--font-scale))`. As of #46 every font-size in
 * `src/main` is one of those (79 = 78 + 1 exempt overlay literal); `clamp()`, `em`, `rem`, `%` and
 * `var(--x)` are outside this gate, which is why the form check exists rather than only the two tables.
 */
export const PAGE_SCALE_BASES = ['11px', '12px', '13px', '14px', '15px', '16px', '22px', '32px']

/** The four steps the corner scale may use (pills and circles are shapes, not steps). */
export const RADIUS_STEPS = ['4px', '8px', '12px', '20px']

/**
 * The spacing ladder: every padding, margin and gap is one of these, plus `0` / `auto` and
 * the two named rhythms (`--panel-gap` 8, `--row-gap` 8, `--pad-row` 12) that resolve onto it.
 * The style-ladder gate and the audit read this list; a new rung is a design decision, so it is
 * made in one place.
 */
export const LADDER = [4, 8, 12, 16, 24, 32]

/**
 * The motion vocabulary. A `transition` or `animation` duration must arrive through one of these
 * tokens; a duration written inline is a rhythm that nobody decided on. `--motion-hold` is the one
 * non-tier token: the quit prompt's fill has to end with the key's one-second hold, and a test keeps
 * it equal to QUIT_HOLD_MS.
 */
export const MOTION_DURATION_TOKENS = {
  transition: [
    '--motion-instant',
    '--motion-fast',
    '--motion-hover',
    '--motion-base',
    '--motion-slow',
    '--motion-off',
  ],
  animation: [
    '--motion-instant',
    '--motion-fast',
    '--motion-hover',
    '--motion-base',
    '--motion-slow',
    '--motion-off',
    '--motion-hold',
    '--motion-pulse',
  ],
}

/**
 * Properties a transition must not name. Animating any of these re-lays out the document on every
 * frame: a long list drops frames, a text block reflows, and a dialog's contents jump. The list is
 * deliberately property names rather than a CSS engine: a new shorthand that moves boxes belongs here
 * the day somebody adds it, which is the same decision as registering a pill.
 */
export const MOTION_LAYOUT_PROPERTIES = [
  'all',
  'width',
  'height',
  'min-width',
  'max-width',
  'min-height',
  'max-height',
  'top',
  'right',
  'bottom',
  'left',
  'inset',
  'inset-block',
  'inset-inline',
  'margin',
  'margin-top',
  'margin-right',
  'margin-bottom',
  'margin-left',
  'padding',
  'padding-top',
  'padding-right',
  'padding-bottom',
  'padding-left',
  'gap',
  'row-gap',
  'column-gap',
  'font-size',
  'line-height',
  'flex-basis',
  'grid-template-rows',
  'grid-template-columns',
]

const DURATION_RE = /^-?(?:\d+|\d*\.\d+)(?:ms|s)$/

/** `var(--motion-fast)` -> `--motion-fast`; anything else -> null. */
const motionTokenOf = (token) => {
  const match = /^var\(\s*(--[-\w]+)\s*\)$/.exec(token)
  return match ? match[1] : null
}

/**
 * Selectors allowed to carry a pill radius. Registered on purpose: adding a selector is
 * a design decision that should be visible in a diff, not a number that sneaks in.
 */
export const PILL_SELECTORS = [
  '.agent-toggle',
  '.space-chip',
  // The agent's welcome suggestions are chips in the same sense: a word-shaped control that sits
  // among other chips. Registered here because a pill is a design decision, not a number.
  '.welcome-chip',
]

/**
 * The only shadows a rule may name. Depth is two decisions per mode (a card on the page, a layer
 * over it), each a single low-strength falloff on the token; a rule that types its own blur radius is
 * a fifth shadow nobody chose. An `inset` bar is a selection mark, not depth, and is allowed.
 */
export const SHADOW_TOKENS = ['--shadow-soft', '--shadow-deep']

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
export const declarations = (css, lineOffset = 0) => {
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
      const line = text.slice(0, offset).split('\n').length + lineOffset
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

/** Split a value into top-level tokens, keeping `clamp(...)` and friends intact. */
const valueTokens = (value) => {
  const tokens = []
  let depth = 0
  let current = ''
  for (const character of value) {
    if (character === '(') depth += 1
    if (character === ')') depth = Math.max(0, depth - 1)
    if (depth === 0 && (character === ' ' || character === ',' || character === '/')) {
      if (current.trim()) tokens.push(current.trim())
      current = ''
      continue
    }
    current += character
  }
  if (current.trim()) tokens.push(current.trim())
  return tokens
}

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
 * The single multiplier font scaling is allowed to use. One name, so the gate can recognise the
 * idiom instead of whitelisting whole values.
 */
export const FONT_SCALE_TOKEN = '--font-scale'

/**
 * `calc(<step> * var(--font-scale))`, in either operand order, resolved down to the step.
 *
 * Returns null for every other shape - a different operator, a second variable, a bare number - so
 * the caller falls through to the ordinary step check and reports the value it actually saw.
 */
export const scaledFontSize = (value, tokens) => {
  const pattern = new RegExp(
    `^calc\\(\\s*(.+?)\\s*\\*\\s*var\\(\\s*${FONT_SCALE_TOKEN}\\s*\\)\\s*\\)$`
  )
  const reversed = new RegExp(
    `^calc\\(\\s*var\\(\\s*${FONT_SCALE_TOKEN}\\s*\\)\\s*\\*\\s*(.+?)\\s*\\)$`
  )
  const base = pattern.exec(value) ?? reversed.exec(value)
  if (base === null) return null
  const resolved = resolveValue(base[1].trim(), tokens)
  if (resolved === null) return null
  // A second variable in the base would make the result depend on two knobs; refuse it by
  // reporting the unresolved text, which then fails the step check with a readable value.
  return resolved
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
 * Colour literals written in code rather than in CSS: `backgroundColor: '#080b12'`, a
 * tab strip colour, `setBackgroundColor(...)`. These are invisible to a stylesheet check
 * and to an inline-`<style>` check, and they are exactly the literals that survive a
 * theme change and leave a dark window behind a light page.
 *
 * Custom-property definitions inside `<style>` blocks are removed before scanning, so
 * they are not reported twice.
 */
export const codeColourLiterals = (source) => {
  // A line may carry `// colour-literal:ok <value> <reason>`. The value is required because
  // an exception that only names a line silently transfers to whatever colour is written
  // there next; the reason is required because an exception without one is a shrug.
  const withoutStyles = source.replace(/<style[^>]*>[\s\S]*?<\/style>/gi, (match) => match.replace(/[^\n]/g, ' '))
  // Template literals that are stylesheets count as stylesheets, not as code: the token block of a
  // page is where literals belong. They are still checked, by `checkCss`, as CSS.
  const withoutTemplates = tokenTemplateBlocks(withoutStyles).reduce((text, block) => {
    const lines = block.css.split('\n')
    const blanked = lines.map((line) => ' '.repeat(line.length)).join('\n')
    return text.replace(block.css, blanked)
  }, withoutStyles)
  const withoutExportedCss = exportedCssBlocks(withoutTemplates).reduce((text, block) => {
    return text.replace(block.css, block.css.replace(/[^\n]/g, ' '))
  }, withoutTemplates)
  // `//` line comments too, but only where one can start: at a line start or after
  // whitespace. A URL's `://` is preceded by a colon, so it survives.
  const withoutLineComments = withoutExportedCss.replace(/(^|\s)\/\/[^\n]*/g, (match, lead) => lead + ' '.repeat(match.length - lead.length))
  const text = stripComments(withoutLineComments)

  const lineStarts = [0]
  for (let index = 0; index < text.length; index += 1) if (text[index] === '\n') lineStarts.push(index + 1)
  const lineOf = (index) => {
    let low = 0
    let high = lineStarts.length - 1
    while (low < high) {
      const mid = Math.ceil((low + high) / 2)
      if (lineStarts[mid] <= index) low = mid
      else high = mid - 1
    }
    return low + 1
  }

  const found = []
  /** line -> { value, reason } for every registered exception. */
  const allowed = new Map()
  source.split(/\r?\n/).forEach((line, index) => {
    const marker = /\/\/\s*colour-literal:ok\b(.*)$/.exec(line)
    if (!marker) return
    const rest = marker[1].trim()
    const [value = '', ...reasonParts] = rest.split(/\s+/)
    const reason = reasonParts.join(' ').trim()
    const lineNumber = index + 1
    if (!value) {
      found.push({ line: lineNumber, text: marker[0].trim(), kind: 'marker-without-value' })
      return
    }
    if (!reason) found.push({ line: lineNumber, text: marker[0].trim(), kind: 'marker-without-reason' })
    allowed.set(lineNumber, { value, reason })
  })
  const used = new Set()

  const consider = (line, literal) => {
    const exception = allowed.get(line)
    if (exception) {
      if (exception.value.toLowerCase() === literal.toLowerCase()) {
        used.add(line)
        return
      }
      // Registered a value, but the line now carries a different one: the exception must
      // not follow the edit.
      found.push({
        line,
        text: literal,
        kind: 'marker-value-mismatch',
      })
      return
    }
    found.push({ line, text: literal, kind: 'literal' })
  }

  for (const { re } of COLOUR_PATTERNS) {
    re.lastIndex = 0
    for (const match of text.matchAll(re)) {
      consider(lineOf(match.index), match[0].replace(/\s+/g, ' '))
    }
  }
  for (const match of text.matchAll(namedColourPattern)) {
    if (COLOUR_KEYWORDS.includes(match[1].toLowerCase())) continue
    consider(lineOf(match.index), match[0])
  }
  for (const [line, exception] of allowed) {
    if (!used.has(line)) {
      found.push({ line, text: exception.value, kind: 'stale-marker' })
    }
  }
  return found.sort((a, b) => a.line - b.line)
}


/**
 * Stylesheets that are not files: the new-tab and history pages are HTML strings inside
 * `src/main/index.ts`, each with its own `<style>`. A check that only reads
 * `styles.css` is blind to them by exactly the amount of style that lives here - and
 * these two pages are full pages, not fragments.
 *
 * Returns `{ css, line }` per block, where `line` is the 1-based line in the source file
 * that the block's first line sits on, so violations can name a place a person can open.
 */
export const inlineStyleBlocks = (source) => {
  const out = []
  const re = /<style[^>]*>([\s\S]*?)<\/style>/gi
  let match
  while ((match = re.exec(source)) !== null) {
    const cssStart = match.index + match[0].indexOf('>') + 1
    const line = source.slice(0, cssStart).split('\n').length
    out.push({ css: match[1], line })
  }
  return out
}

/**
 * Stylesheets exported as template literals rather than written inside a page.
 *
 * `bookmarks-page.ts` keeps its rules in `BOOKMARKS_CSS` and takes them as an argument, so the
 * `<style>` scan above cannot see them: there is no `<style>` tag in that file, only a constant
 * with a comment promising no literals. Promises are not checks, so this reads that constant
 * too. It only matches names that contain `CSS`, which keeps ordinary template literals out.
 */
/**
 * Stylesheets exported as template literals rather than written inside a page.
 *
 * `bookmarks-page.ts` keeps its rules in `BOOKMARKS_CSS` and takes them as an argument, so the
 * `<style>` scan above cannot see them: there is no `<style>` tag in that file, only a constant
 * with a comment promising no literals. Promises are not checks, so this reads that constant
 * too. It only matches names that contain `CSS`, which keeps ordinary template literals out.
 */
export const exportedCssBlocks = (source) => {
  const out = []
  const re = /export\s+const\s+([A-Za-z0-9_]*CSS[A-Za-z0-9_]*)\s*=\s*`([\s\S]*?)`/g
  let match
  while ((match = re.exec(source)) !== null) {
    const cssStart = match.index + match[0].indexOf('`') + 1
    const line = source.slice(0, cssStart).split('\n').length
    out.push({ name: match[1], css: match[2], line })
  }
  return out
}

/**
 * A stylesheet written as a bare template literal that opens with `:root`.
 *
 * `PAGE_TOKENS` is the shared palette three pages interpolate, so it is neither inside a `<style>`
 * tag nor named `*CSS*`. Without this, its levels were counted as colour literals in code - the
 * budget test called them "literals that survive a theme change" while they were the token block
 * itself.
 *
 * The rule is deliberately narrow: the first non-space character after the backtick must be `:root`.
 */
export const tokenTemplateBlocks = (source) => {
  const out = []
  const re = /`([\s\S]*?)`/g
  let match
  while ((match = re.exec(source)) !== null) {
    if (!match[1].trimStart().startsWith(':root')) continue
    const cssStart = match.index + 1
    const line = source.slice(0, cssStart).split('\n').length
    out.push({ name: 'token template', css: match[1], line })
  }
  return out
}

/**
 * The tokens a page borrows when it opens with `${PAGE_TOKENS}`.
 *
 * By name, never by position: `tokenTemplateBlocks` finds every backtick template that starts with
 * `:root`, and taking the first of those would silently borrow the wrong table the day a second one
 * appears above PAGE_TOKENS. So the constant is matched by its name, and the position-based lookup is
 * kept only to assert that there is exactly one candidate - if another `:root` template shows up, the
 * borrowing rule itself is out of date and says so instead of guessing.
 *
 * Returns `{ tokens, problem }`: `problem` is a sentence for the caller to report, never a throw, so a
 * CLI run and a test both get a readable line instead of a stack.
 */
export const sharedTokenTemplate = (source, name = 'PAGE_TOKENS') => {
  // Built from a string, so the name is not interpolated into a regex literal by accident.
  const named = new RegExp('const\\s+' + name + '\\s*=\\s*`([\\s\\S]*?)`').exec(source);
  return named === null ? '' : named[1];
};

/**
 * The forms a page borrows the shared table with.
 *
 * `$ {PAGE_TOKENS}` was the only one until #46: the scale now has to reach the block, so pages open with
 * `$ {pageTokens(pageFontScale())}` and the constant is only read by that function. Both forms mean "the
 * rest of my variables come from PAGE_TOKENS", and a page that uses neither declares its own.
 */
const BORROW_MARKERS = ['${PAGE_TOKENS}', '${pageTokens('];

export const isBorrowedCss = (css) => /^\s*\$\{(?:PAGE_TOKENS|pageTokens\()/.test(css);

export const borrowedTokens = (source) => {
  if (!BORROW_MARKERS.some((marker) => source.includes(marker))) return { tokens: null, problem: null };
  const css = sharedTokenTemplate(source, 'PAGE_TOKENS');
  if (css === '') {
    return {
      tokens: null,
      problem: 'a page borrows PAGE_TOKENS but this file declares no `const PAGE_TOKENS = `...',
    };
  }
  // The shape check, which replaced "there must be exactly one :root template in the file": what
  // borrowing needs is "the constant I named is a token table", not "this file holds one template".
  // The old rule would have turned every borrowing page red the day a page legitimately added its own
  // SHELL_TOKENS, while matching by name was still correct.
  if (!css.trimStart().startsWith(':root')) {
    return {
      tokens: null,
      problem: 'the constant named PAGE_TOKENS is not a :root token table (it starts with "' + css.trim().slice(0, 24) + '")',
    };
  }
  return { tokens: tokenValues(css), problem: null };
};

/** Every stylesheet in a source file, wherever it is written. */
export const cssBlocksIn = (source) => [
  ...inlineStyleBlocks(source),
  ...exportedCssBlocks(source),
  ...tokenTemplateBlocks(source),
]

/**
 * Return every violation in `css`. Pure: no filesystem access, so a test can feed it a
 * planted fault and check that it is caught - a checker that only ever passes is worse
 * than no checker.
 */
export const checkCss = (css, lineOffset = 0, options = {}) => {
  const decls = declarations(css, lineOffset)
  // A page may prefix a shared constant instead of declaring its own tokens (PAGE_TOKENS). Those
  // definitions live in another string, so the caller hands them in; the block's own declarations
  // are applied afterwards and win, which is what "prefix, then override" means in CSS too.
  const tokens = new Map(options.tokens ?? [])
  for (const [name, value] of tokenValues(css)) tokens.set(name, value)
  const fontSteps = options.fontSteps ?? FONT_STEPS
  // Bases that are legal only inside `calc(<base> * var(--font-scale))`; a bare literal is still judged
  // against `fontSteps`, so registering one here does not open a new step.
  const scaleBases = options.scaleBases ?? []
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

  /**
   * A motion shorthand names both a duration and a curve. This checks the named tokens against the
   * vocabulary for the property: a typo (`--motion-hol`) renders as no transition at all, and
   * `--motion-hold` on a transition would make every hover take a second.
   */
  const checkMotionTokens = (decl, kind) => {
    const shorthand = decl.property === kind
    const allowed = [...MOTION_DURATION_TOKENS[kind]]
    if (shorthand) allowed.push('--motion-ease', '--motion-ease-in')
    // An inline page's block borrows the shell's tokens and is checked on its own, so "not defined"
    // is only meaningful when this stylesheet is the one that defines the vocabulary.
    const definesVocabulary = tokens.has('--motion-fast')
    for (const token of valueTokens(decl.value)) {
      const name = motionTokenOf(token)
      if (name === null || !name.startsWith('--motion-')) continue
      if (allowed.includes(name) && (!definesVocabulary || tokens.has(name))) continue
      violations.push({
        rule: 'motion-duration',
        line: decl.line,
        selector: decl.selector,
        property: decl.property,
        value: decl.value,
        detail: allowed.includes(name)
          ? `${name} is not defined; a misspelled motion token renders as no motion`
          : `${name} is not part of the ${kind} vocabulary (${allowed.join(' / ')})`,
      })
    }
  }

  for (const decl of decls) {
    const isTokenDefinition = decl.property.startsWith('--')

    if (!isTokenDefinition) {
      const literals = colourLiteralsIn(decl.value)
      if (literals.length > 0) {
        // One entry per declaration, not per literal: a gradient with four stops is one
        // place to fix, and four identical lines would make the count mean nothing.
        const kinds = [...new Set(literals.map((literal) => literal.kind))].join(', ')
        violations.push({
          rule: 'colour-literal',
          line: decl.line,
          selector: decl.selector,
          property: decl.property,
          value: decl.value,
          detail: `${literals.length} colour literal(s) [${kinds}] outside a custom property; define it on --* and use var()`,
        })
      }
    }

    if (decl.property === 'font-size') {
      const resolved = resolvedOrReport(decl, 'font')
      if (resolved !== null) {
        // Font scaling is one registered multiplier over a step, never a free expression.
        // `calc(12px * var(--font-scale))` is allowed; `calc(12px + 2px)` and `calc(11px * ...)`
        // are not, so the ladder still decides which sizes exist and the scale decides how big
        // they look. Anything else that reaches this point is judged as a step.
        const scaled = scaledFontSize(resolved, tokens)
        if (scaled !== null) {
          if (!tokens.has(FONT_SCALE_TOKEN)) {
            violations.push({
              rule: 'font-scale-undefined',
              line: decl.line,
              selector: decl.selector,
              property: decl.property,
              value: decl.value,
              detail: `font-size is scaled by ${FONT_SCALE_TOKEN}, which nothing defines`,
            })
          } else if (!fontSteps.includes(scaled) && !scaleBases.includes(scaled)) {
            violations.push({
              rule: 'font-step',
              line: decl.line,
              selector: decl.selector,
              property: decl.property,
              value: decl.value,
              detail: `scaled font-size ${scaled} is not one of ${fontSteps.join(" / ")}${scaleBases.length > 0 ? ' (or a registered scale base: ' + scaleBases.join(' / ') + ')' : ''}; scale a step, do not invent one`,
            })
          }
          continue
        }
        for (const token of valueTokens(resolved)) {
          if (!fontSteps.includes(token) && !['0', 'inherit'].includes(token)) {
            violations.push({
              rule: 'font-step',
              line: decl.line,
              selector: decl.selector,
              property: decl.property,
              value: decl.value,
              detail: `font-size ${token} is not one of ${fontSteps.join(" / ")}`,
            })
          }
        }
      }
    }

    if (/^border(-(top|right|bottom|left))?-radius$/.test(decl.property)) {
      if (isTokenDefinition) continue // the definition is judged by its uses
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

    // Depth. A shadow names one of the two depth tokens; a rule that types its own offsets is
    // a third depth nobody chose, and it is the one that survives a mode change unread. An
    // `inset` bar (a selected row's mark) is a selection state, not a drop shadow, and passes.
    if (decl.property === 'box-shadow' && !isTokenDefinition) {
      const named = SHADOW_TOKENS.some((token) => decl.value.includes(`var(${token})`))
      const inset = /^inset\b/.test(decl.value)
      if (!named && !inset) {
        violations.push({
          rule: 'shadow-token',
          line: decl.line,
          selector: decl.selector,
          property: decl.property,
          value: decl.value,
          detail: `box-shadow must name ${SHADOW_TOKENS.join(' or ')} (or be an inset bar); a blur radius typed here is a depth nobody decided`,
        })
      }
    }

    // Motion. Two rules, both about what a change is made of rather than how it looks:
    //   1. a duration comes from the vocabulary, never from a number typed at the rule;
    //   2. a transition never names a property whose animation re-lays out the document.
    // Keyframe blocks are parsed under their `from` / `to` / percentage selectors, so the second rule
    // reaches them as well: a keyframe that animates width is the same jank with a different spelling.
    if (decl.property === 'transition' || decl.property === 'transition-duration') {
      checkMotionTokens(decl, 'transition')
      for (const token of valueTokens(decl.value)) {
        if (DURATION_RE.test(token)) {
          violations.push({
            rule: 'motion-duration',
            line: decl.line,
            selector: decl.selector,
            property: decl.property,
            value: decl.value,
            detail: `transition duration ${token} is written inline; use var(--motion-*) so one change moves every surface`,
          })
        }
      }
    }
    if (decl.property === 'animation' || decl.property === 'animation-duration') {
      checkMotionTokens(decl, 'animation')
      for (const token of valueTokens(decl.value)) {
        if (!DURATION_RE.test(token)) continue
        violations.push({
          rule: 'motion-duration',
          line: decl.line,
          selector: decl.selector,
          property: decl.property,
          value: decl.value,
          detail: `animation duration ${token} is written inline; use var(--motion-*) so one change moves every surface`,
        })
      }
    }
    if (decl.property === 'transition' || decl.property === 'transition-property' || decl.property === 'will-change') {
      for (const token of valueTokens(decl.value)) {
        if (MOTION_LAYOUT_PROPERTIES.includes(token)) {
          violations.push({
            rule: 'motion-layout',
            line: decl.line,
            selector: decl.selector,
            property: decl.property,
            value: decl.value,
            detail: `${token} is not a composited property; animate transform/opacity instead`,
          })
        }
      }
    }
    if (/^(from|to|\d+(?:\.\d+)?%)$/.test(decl.selector) && MOTION_LAYOUT_PROPERTIES.includes(decl.property)) {
      violations.push({
        rule: 'motion-layout',
        line: decl.line,
        selector: decl.selector,
        property: decl.property,
        value: decl.value,
        detail: `keyframe animates ${decl.property}, which re-lays out every frame; animate transform/opacity`,
      })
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

  // Inline `<style>` blocks in the main process. These are whole pages, and they are the
  // half of the interface a stylesheet-only check never sees.
  // The generated pages' stylesheets moved out of `index.ts` in #116: the history page lives in
  // `protocol/pages/history.ts`, and the palette they share is `protocol/page-tokens.ts`. The list is
  // explicit rather than a directory walk because each new page must be added on purpose - a walk
  // would silently scan fewer files the day one moves.
  const inlineSources = [
    'src/main/index.ts',
    'src/main/bookmarks-page.ts',
    'src/main/protocol/page-tokens.ts',
    'src/main/protocol/pages/history.ts',
    'src/main/protocol/pages/translate.ts',
    'src/main/protocol/pages/recall.ts',
  ]
    .map((entry) => path.join(ROOT, entry))
    .filter((candidate) => existsSync(candidate))
  // A page module holds only half its stylesheet: `index.ts` prefixes PAGE_TOKENS when it renders it
  // (that is what `bookmarks-route-contract` checks). So a page module's CSS block borrows the table
  // even though the `$ {pageTokens(...)}` prefix lives in another file - without this, every scaled
  // font-size in bookmarks-page.ts reads as "--font-scale, which nothing defines".
  const tokenSource = inlineSources.find((candidate) => path.basename(candidate) === 'page-tokens.ts')
  const sharedCss = tokenSource === undefined ? '' : sharedTokenTemplate(readFileSync(tokenSource, 'utf8'))
  // The token file holds the table and nothing else, so it has no borrow marker of its own: read the
  // named constant directly instead of asking `borrowedTokens` (which answers "not borrowed" there).
  const sharedTable = sharedCss === '' ? null : tokenValues(sharedCss)
  const inlineViolations = []
  let inlineBlocks = 0
  let inlineScanned = 0
  for (const source of inlineSources) {
    let text
    try {
      text = readFileSync(source, 'utf8')
    } catch (error) {
      console.error(`check-tokens: cannot read ${source} (${error.message})`)
      process.exit(2)
    }
    const relativeSource = path.relative(ROOT, source).replaceAll(path.sep, '/')
    // A page may prefix the shared constant instead of declaring its own tokens; those definitions
    // live in a different string in the same file, so they are handed to the check here - by name.
    const borrowing = borrowedTokens(text)
    // A page module is only half its stylesheet: `pageTokens(scale)` lives in `protocol/page-tokens.ts`
    // now. When that table is available, borrowing it is the expected shape, not a problem; report the
    // missing-constant problem only when there is no table to borrow.
    const shared = borrowing.tokens ?? sharedTable
    if (borrowing.problem !== null && shared === null) {
      inlineBlocks += 1
      inlineViolations.push({
        rule: 'borrowed-tokens',
        line: 1,
        file: relativeSource,
        detail: borrowing.problem,
      })
    }
    for (const block of cssBlocksIn(text)) {
      inlineBlocks += 1
      const borrowed =
        shared !== null && (isBorrowedCss(block.css) || relativeSource !== 'src/main/index.ts')
      const result = checkCss(block.css, block.line - 1, {
        fontSteps: PAGE_FONT_STEPS,
        scaleBases: PAGE_SCALE_BASES,
        ...(borrowed ? { tokens: shared } : {}),
      })
      inlineScanned += result.scanned
      const name = 'name' in block ? block.name : null
      for (const violation of result.violations) {
        const entry = { ...violation, file: relativeSource }
        // A named block is not a page, so the selector alone would not say where to look.
        if (name) entry.selector = `${name} ${violation.selector ?? ''}`.trim()
        inlineViolations.push(entry)
      }
    }
  }


  // Colour literals written in code. Same rule as CSS, different hiding place: these do
  // not live in a stylesheet or in an inline <style>, so nothing above would see them.
  const codeSources = []
  const walk = (dir) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(ts|tsx)$/.test(entry.name)) codeSources.push(full)
    }
  }
  walk(path.join(ROOT, 'src'))
  const codeViolations = []
  for (const source of codeSources) {
    const relativeSource = path.relative(ROOT, source).replaceAll(path.sep, '/')
    for (const literal of codeColourLiterals(readFileSync(source, 'utf8'))) {
      codeViolations.push({ file: relativeSource, line: literal.line, literal })
    }
  }
  const byRule = [...violations, ...inlineViolations, ...codeViolations.map((v) => ({ rule: 'code-colour-literal' }))].reduce(
    (acc, v) => ({ ...acc, [v.rule]: (acc[v.rule] ?? 0) + 1 }),
    {},
  )
  const total = violations.length + inlineViolations.length + codeViolations.length

  if (asJson) {
    console.log(
      JSON.stringify(
        {
          file: relative,
          scanned,
          inline: { files: inlineSources.length, blocks: inlineBlocks, declarations: inlineScanned },
          violations: total,
          byRule,
          items: [...violations, ...inlineViolations],
        },
        null,
        2,
      ),
    )
  } else {
    for (const violation of violations) console.log(format(relative, violation))
    for (const violation of inlineViolations) console.log(format(violation.file, violation))
    for (const violation of codeViolations) {
      console.log(
        `${violation.file}:${violation.line}: colour literal ${violation.literal.text} written in code - move it onto a shared constant or a CSS token, the same as a rule would`,
      )
    }
    console.log('')
    console.log(
      `${relative}: ${total} violation(s) across ${scanned} declarations` +
        ` (+ ${inlineBlocks} inline <style> block(s) in ${inlineSources.length} file(s), ${inlineScanned} declarations)` +
        (total ? ` (${Object.entries(byRule).map(([k, n]) => `${k} ${n}`).join(', ')})` : ''),
    )
    if (inlineViolations.length > 0) {
      console.log(`  of which ${violations.length} in ${relative}, ${inlineViolations.length} in inline <style> blocks`)
    }
  }

  process.exit(total ? 1 : 0)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()






