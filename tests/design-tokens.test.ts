/**
 * The alignment rules written as a check instead of an adjective.
 *
 * Owner's complaint was "the appearance is not aligned" - which cannot be tested, argued
 * about productively, or defended against the next "just tweak it" change. The three
 * rules below are the testable remainder: colours arrive through tokens, type comes from
 * six steps, corners come from five plus registered pills.
 *
 * Two halves, deliberately:
 *
 *   - the *detector* is pinned here, against planted faults. A checker that only ever
 *     passes is worse than no checker: it reports "aligned" while having looked at
 *     nothing.
 *   - the *stylesheet* is measured by `scripts/check-tokens.mjs`, whose exit code is the
 *     gate. The colour count is expressed as a ratchet (see COLOUR_BUDGET): the token
 *     rewrite is in progress, so today's job is to make sure the number cannot go *up*
 *     while it comes down. When the rewrite lands, COLOUR_BUDGET goes to 0 and the
 *     ratchet becomes an absolute rule.
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'
import type { CheckResult, Declaration } from '../scripts/check-tokens.mjs'

/**
 * Colour literals allowed outside custom properties. Zero, now that the token layer
 * carries them: a colour written in a rule cannot be changed in one place, and "the
 * palette drifted" stops being detectable. This started as a ratchet (58 -> 0) while the
 * rewrite was in flight; with the rewrite landed it is an absolute rule.
 */
const COLOUR_BUDGET = 0

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const STYLES = path.join(REPO_ROOT, 'src', 'renderer', 'src', 'styles.css')
const readStyles = (): string => readFileSync(STYLES, 'utf8')

/**
 * The checker lives in `scripts/` as a plain ES module so it can also be run as a CLI.
 * It is loaded by absolute URL rather than by a relative import: the compiled tests run
 * from a temporary directory outside the repository, so `../scripts/...` would resolve
 * to a path that does not exist there.
 */
type Checker = {
  FONT_STEPS: string[]
  PAGE_FONT_STEPS: string[]
  PAGE_SCALE_BASES: string[]
  RADIUS_STEPS: string[]
  PILL_SELECTORS: string[]
  declarations: (css: string, lineOffset?: number) => Declaration[]
  inlineStyleBlocks: (source: string) => Array<{ css: string; line: number }>
  codeColourLiterals: (source: string) => Array<{ line: number; text: string; kind: string }>
  tokenValues: (css: string) => Map<string, string>
  borrowedTokens: (source: string) => { tokens: Map<string, string> | null; problem: string | null }
  isBorrowedCss: (css: string) => boolean
  sharedTokenTemplate: (source: string, name?: string) => string
  checkCss: (
    css: string,
    lineOffset?: number,
    options?: { fontSteps?: string[]; scaleBases?: string[]; tokens?: Map<string, string> },
  ) => CheckResult
}

let cached: Checker | null = null
const checker = async (): Promise<Checker> => {
  if (!cached) {
    const url = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'check-tokens.mjs')).href
    cached = (await import(url)) as Checker
  }
  return cached
}

const count = async (css: string, rule: string): Promise<number> =>
  (await checker()).checkCss(css).violations.filter((v) => v.rule === rule).length

test('the parser reads the real stylesheet (a check that reads nothing must not pass)', async () => {
  const css = readStyles()
  const decls = (await checker()).declarations(css)
  assert.ok(decls.length > 500, `expected hundreds of declarations, parsed ${decls.length}`)
  const tokens = decls.filter((d) => d.property.startsWith('--'))
  assert.ok(tokens.length > 10, `expected the token block to be parsed too, found ${tokens.length} custom properties`)
})

test('a colour literal outside a token is caught, and one inside a token is not', async () => {
  assert.equal(await count('.x { color: #fff; }', 'colour-literal'), 1, 'a hex in a normal property must be caught')

  const good = ':root { --ink: #ffffff; } .x { color: var(--ink); }'
  assert.equal(await count(good, 'colour-literal'), 0, 'a hex on a custom property is where colours are supposed to live')

  // Every colour syntax we accept today, so a new one cannot slip through by being unlisted.
  for (const literal of ['rgb(1 2 3)', 'hsl(1 2% 3%)', 'oklch(17% .04 253.83)', 'color(display-p3 1 0 0)', '#abcdef80']) {
    assert.equal(await count(`.x { background: ${literal}; }`, 'colour-literal'), 1, `${literal} must be caught`)
  }
  for (const keyword of ['transparent', 'currentColor', 'inherit']) {
    assert.equal(await count(`.x { color: ${keyword}; }`, 'colour-literal'), 0, `${keyword} names a role, not a colour`)
  }
})

test('font-size and radius are held to their steps', async () => {
  const { FONT_STEPS, RADIUS_STEPS } = await checker()
  for (const step of FONT_STEPS) {
    assert.equal(await count(`.x { font-size: ${step}; }`, 'font-step'), 0, `${step} is a step`)
  }
  assert.equal(await count('.x { font-size: 11px; }', 'font-step'), 1, '11px is not a step')
  assert.equal(await count('.x { font-size: 1.2rem; }', 'font-step'), 1, 'a relative size is still outside the scale')

  for (const step of RADIUS_STEPS) {
    assert.equal(await count(`.x { border-radius: ${step}; }`, 'radius-step'), 0, `${step} is a step`)
  }
  assert.equal(await count('.x { border-radius: 5px; }', 'radius-step'), 1, '5px is not a step')
  assert.equal(await count('.x { border-radius: 50%; }', 'radius-step'), 0, 'a circle is a shape, not a step')
})

test('a pill is allowed only where it was registered', async () => {
  const registered = (await checker()).PILL_SELECTORS[0]
  assert.equal(await count(`${registered} { border-radius: 999px; }`, 'radius-step'), 0, 'registered pills pass')
  assert.equal(await count('.something-else { border-radius: 999px; }', 'radius-step'), 1, 'an unregistered pill is a decision nobody made')
})

test('violations name the line the value is on', async () => {
  const css = [':root {', '  --ink: #fff;', '}', '', '.x {', '  color: #000;', '}'].join('\n')
  const [violation] = (await checker()).checkCss(css).violations
  assert.equal(violation.property, 'color')
  assert.equal(violation.line, 6, `expected line 6, got ${violation.line}`)
})

test('a planted fault in the real stylesheet is caught, and only it', async () => {
  const real = readStyles()
  const baseline = await count(real, 'colour-literal')
  const planted = `${real}\n.__planted { color: #123456; }\n`
  assert.equal(await count(planted, 'colour-literal'), baseline + 1, 'the real file plus one hex must yield exactly one more')
})

test('the stylesheet has no more colour literals than the budget', async () => {
  const literals = await count(readStyles(), 'colour-literal')
  assert.ok(
    literals <= COLOUR_BUDGET,
    `${literals} colour literals outside custom properties, budget is ${COLOUR_BUDGET}. ` +
      'Move the colour onto a --token and use var(); the budget only goes down.',
  )
})

test('the stylesheet stays on the type and corner scales', async () => {
  const css = readStyles()
  assert.equal(await count(css, 'font-step'), 0, 'every font-size must be one of the six steps')
  assert.equal(await count(css, 'radius-step'), 0, 'every border-radius must be a step, a circle, or a registered pill')
})



/**
 * The other half of the interface: the new-tab and history pages are HTML strings inside
 * `src/main/index.ts`, each with its own `<style>`. They are whole pages, and a check that
 * reads only `styles.css` is blind to them by exactly their size - which is how they kept
 * a dark palette for a day after the stylesheet turned light.
 */
test('inline <style> blocks are found, with line numbers in the source file', async () => {
  const api = await checker()
  const source = ['const page = `', '<style>', '  body { color: #fff; }', '</style>', '`'].join('\n')
  const blocks = api.inlineStyleBlocks(source)
  assert.equal(blocks.length, 1, 'one block')
  const [violation] = api.checkCss(blocks[0].css, blocks[0].line - 1).violations
  assert.equal(violation.rule, 'colour-literal')
  assert.equal(violation.line, 3, `expected line 3 of the source, got ${violation.line}`)
})

test('the shared token extractor takes the named constant, never the first template', async () => {
  const api = await checker()
  // #116: the table moved to the pages' directory; the extractor still takes it by name.
  const real = readFileSync(path.join(REPO_ROOT, 'src', 'main', 'protocol', 'page-tokens.ts'), 'utf8')

  // 1. Positive: the real file, with the counts the parity floors also use.
  const css = api.sharedTokenTemplate(real)
  assert.ok(css.length > 0, 'the real file must yield the constant');
  const hex = (text: string): number => (text.match(/--[a-z0-9-]+\s*:\s*#[0-9a-fA-F]{3,8}\s*;/g) ?? []).length;
  const darkAt = css.indexOf('@media (prefers-color-scheme: dark)');
  assert.ok(darkAt > 0, 'PAGE_TOKENS must still carry a dark block');
  assert.equal(hex(css.slice(0, darkAt)), 21, 'light hex declarations');
  assert.equal(hex(css.slice(darkAt)), 22, 'dark hex declarations');

  // 2. Negative: an unknown name is empty, never "the first :root template in the file".
  assert.equal(api.sharedTokenTemplate(real, 'NOT_A_TOKENS'), '', 'an unknown name must not fall back');

  // 3. Position independence - the input that the old `tokenTemplateBlocks(text)[0]` got wrong. The
  //    answer is "take the named constant anyway", not "refuse": a page adding its own SHELL_TOKENS
  //    tomorrow is a legitimate change and must not turn every borrowing page red.
  const LF = String.fromCharCode(10)
  const decoy = ['const DECOY = `', ':root { --ink: #000000; }', '`', ''].join(LF) + real
  assert.equal(api.sharedTokenTemplate(decoy), css, 'a decoy above the constant must not be picked');
  assert.equal(api.borrowedTokens(decoy).problem, null, 'a second :root template is not a reason to refuse');
  assert.deepEqual(
    [...(api.borrowedTokens(decoy).tokens ?? new Map()).keys()].sort(),
    [...(api.borrowedTokens(real).tokens ?? new Map()).keys()].sort(),
    'the decoy must not change which table a borrowing page gets',
  );

  // The shape check: a constant matched by name that is not a :root table is the "right name, wrong
  // thing" path, and it has to say so instead of seeding an empty palette.
  const notATable = ['const PAGE_TOKENS = `', 'body { color: red; }', '`'].join(LF)
  assert.match(
    api.borrowedTokens(notATable + LF + 'const page = `<style>${PAGE_TOKENS}</style>`').problem ?? '',
    /not a :root token table/,
    'a same-named constant that is not a token table must be named',
  );

  // And the borrowing wrapper: no borrowing means nothing to do; borrowing without the constant is named.
  assert.deepEqual(api.borrowedTokens('const x = 1;'), { tokens: null, problem: null });
  const missing = ['const page = `<style>', '${PAGE_TOKENS}', '</style>`'].join(LF)
  assert.match(api.borrowedTokens(missing).problem ?? '', /declares no/, 'a missing constant must be named');
  assert.equal(api.borrowedTokens(real).problem, null, 'the real file must borrow cleanly');
});

test('the real main process is scanned, and its inline pages are on the same rules', async () => {
  const api = await checker()
  // #116: three pages moved out of the composition root. The scan follows them, or it would silently
  // cover less than it did the day before the move.
  const sources = [
    'src/main/index.ts',
    'src/main/internal-pages.ts',
    'src/main/protocol/pages/history.ts',
    'src/main/protocol/pages/translate.ts',
    'src/main/protocol/pages/recall.ts',
  ]
  const pageTokens = api.sharedTokenTemplate(
    readFileSync(path.join(REPO_ROOT, 'src', 'main', 'protocol', 'page-tokens.ts'), 'utf8'),
  )
  const borrowed = api.tokenValues(pageTokens)

  let blocks = 0
  let scanned = 0
  const violations: string[] = []
  for (const rel of sources) {
    const source = readFileSync(path.join(REPO_ROOT, rel), 'utf8')
    const found = api.inlineStyleBlocks(source)
    blocks += found.length
    for (const block of found) {
      const usesShared = api.isBorrowedCss(block.css)
      const result = api.checkCss(block.css, block.line - 1, {
        fontSteps: api.PAGE_FONT_STEPS,
        scaleBases: api.PAGE_SCALE_BASES,
        ...(usesShared ? { tokens: borrowed } : {}),
      })
      scanned += result.scanned
      for (const violation of result.violations) {
        violations.push(`${rel}:${violation.line} ${violation.property}: ${violation.value}`)
      }
    }
  }
  assert.ok(blocks >= 2, `expected the new-tab and page stylesheets, found ${blocks} block(s)`)
  assert.ok(scanned > 100, `expected a page's worth of declarations, scanned ${scanned}`)
  assert.deepEqual(violations, [], 'inline pages must follow the same colour, type and corner rules')
})

/**
 * Colours written in code - `backgroundColor: '#080b12'`, a tab strip colour. These are
 * the literals that survive a theme change: the stylesheet turns light and the window
 * still paints dark, because the value was never in a stylesheet at all.
 *
 * A count is the wrong shape for this. Four literals here are three different things -
 * two tab-dot identity colours and one window background that has to be known before any
 * stylesheet is parsed (all three registered at their line with a reason), and one real
 * defect. So the expectation is *which* literal remains, not how many:
 */
const KNOWN_CODE_LITERALS: string[] = []

/**
 * Three of those four are legitimate and should move to a registered exception at their
 * line (`// colour-literal:ok <value> <reason>`), which shrinks this list to the one real
 * defect - `#10131a` paints the content area dark on every tab switch. The list is written
 * out in full rather than counted so that list can only change on purpose.
 */

test('a colour literal in code is caught, and a comment or a token definition is not', async () => {
  const api = await checker()
  const source = [
    "const page = `", // 1
    '<style>', // 2
    '  :root { --ink: #ffffff; }', // 3
    '</style>', // 4
    '`', // 5
    "const window = { backgroundColor: '#080b12' }", // 6
    "// const other = '#123456'", // 7
  ].join('\n')
  const found = api.codeColourLiterals(source)
  assert.deepEqual(
    found.map((literal) => literal.text),
    ['#080b12'],
    'a token definition inside <style> and a commented-out literal are not code literals',
  )
  assert.equal(found[0].line, 6, `expected line 6, got ${found[0].line}`)
})

test('code files carry no more colour literals than the budget', async () => {
  const api = await checker()
  const offenders: string[] = []
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.(ts|tsx)$/.test(entry.name)) {
        for (const literal of api.codeColourLiterals(readFileSync(full, 'utf8'))) {
          offenders.push(`${path.relative(REPO_ROOT, full).replaceAll('\\', '/')}:${literal.line} ${literal.text}`)
        }
      }
    }
  }
  walk(path.join(REPO_ROOT, 'src'))
  assert.deepEqual(
    offenders,
    KNOWN_CODE_LITERALS,
    'colour literals in code changed. Register an exception at its line with `// colour-literal:ok <value> <reason>`, or move the colour onto a shared constant.',
  )
})




test('font scaling is one registered multiplier over a step', async () => {
  const mod = await checker()
  const withScale = (value: string): string =>
    ':root {\n  --font-scale: 1.1;\n  --fs-sm: 12px;\n}\n.x {\n  font-size: ' + value + ';\n}\n'
  const rules = (css: string): string[] => mod.checkCss(css).violations.map((v) => v.rule)

  assert.deepEqual(rules(withScale('calc(12px * var(--font-scale))')), [], 'a scaled step was rejected')
  assert.deepEqual(rules(withScale('calc(var(--font-scale) * 12px)')), [], 'the reversed operand order was rejected')
  assert.deepEqual(rules(withScale('calc(var(--fs-sm) * var(--font-scale))')), [], 'a scaled token was rejected')

  assert.deepEqual(rules(withScale('calc(11px * var(--font-scale))')), ['font-step'], 'scaling an off-ladder size was allowed')
  assert.deepEqual(rules(withScale('calc(12px + var(--font-scale))')), ['font-step'], 'an additive expression slipped past the step check')
  assert.deepEqual(
    rules('.x {\n  font-size: calc(12px * var(--font-scale));\n}\n'),
    ['font-scale-undefined'],
    'a scale nobody defines was accepted'
  )
})
/**
 * The four decisions this round closed: three type steps, four corner steps, three
 * registered pills and two shadow tokens. Each is asserted twice - as a constant (so a
 * scale change is a deliberate diff) and against the real stylesheet (so a rule cannot
 * spell around the constant).
 */
test('the shell type scale is three steps, every one of them scaled', async () => {
  const api = await checker()
  assert.deepEqual(api.FONT_STEPS, ['12px', '13px', '15px'], 'the shell type scale changed')
  assert.deepEqual(api.PAGE_FONT_STEPS, ['12px', '13px', '14px', '22px', '32px'], 'the internal pages keep their display steps')
  // #46 added 16 as a **scaling base only**: the empty state had to state the 16px it already inherited in
  // order to scale it. It is deliberately not a step, so a bare `font-size: 16px` still fails - otherwise
  // the fifth step could arrive by borrowing the one rule that needed a multiplier.
  // Two tables on purpose: 11 and 15 are real calc bases that were never steps, and 16 is the inherited
  // body size the empty state had to state in order to scale it.
  assert.deepEqual(
    api.PAGE_SCALE_BASES,
    ['11px', '12px', '13px', '14px', '15px', '16px', '22px', '32px'],
    'the page scale bases changed',
  )

  const sizes = api
    .declarations(readStyles())
    .filter((decl) => decl.property === 'font-size')
  assert.ok(sizes.length > 100, `expected the stylesheet's type rules, found ${sizes.length}`)

  const raw = sizes.filter((decl) => !/calc\(.*var\(--font-scale\)\s*\)\s*$/.test(decl.value))
  assert.deepEqual(
    raw.map((decl) => `${decl.selector} { ${decl.value} }`),
    [],
    'a font-size ignores --font-scale; write calc(<step> * var(--font-scale))',
  )
})

test('the corner scale is four steps, and the pill registry is exactly three', async () => {
  const api = await checker()
  assert.deepEqual(api.RADIUS_STEPS, ['4px', '8px', '12px', '20px'], 'the corner scale changed')
  assert.equal(api.PILL_SELECTORS.length, 3, 'the pill registry is a decision; three selectors were registered')

  const pills = api
    .declarations(readStyles())
    .filter((decl) => /^border(-(top|right|bottom|left))?-radius$/.test(decl.property) && decl.value.includes('999px'))
  assert.equal(pills.length, 3, `expected exactly three 999px declarations, found ${pills.length}: ${pills.map((p) => p.selector).join(', ')}`)
})

test('every shadow names one of the two depth tokens', async () => {
  const api = await checker()
  const violations = api.checkCss(readStyles()).violations.filter((violation) => violation.rule === 'shadow-token')
  assert.deepEqual(violations.map((violation) => `${violation.selector} { ${violation.value} }`), [])
})

test('16 is a scaling base, not a page step: a bare 16px still fails', async () => {
  const api = await checker();
  const tokens = new Map([['--font-scale', '1']]);
  const options = { fontSteps: api.PAGE_FONT_STEPS, scaleBases: api.PAGE_SCALE_BASES, tokens };

  // The shape #46 needed: the empty state states the 16px it already inherited, and multiplies it.
  const scaled = api.checkCss('.empty { font-size: calc(16px * var(--font-scale)); }', 0, options);
  assert.deepEqual(scaled.violations, [], 'a registered base must be allowed inside the multiplier');

  // The same number without the multiplier is a new step, and must stay refused - this is the whole
  // difference between "16 may be a base" and "16 is a legal size".
  const bare = api.checkCss('.empty { font-size: 16px; }', 0, options);
  assert.equal(bare.violations.length, 1, 'a bare 16px must be reported');
  assert.equal(bare.violations[0].rule, 'font-step');
});
