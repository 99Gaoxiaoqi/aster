import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

/**
 * @kind regression
 * Landed on a clean tree and has never gone red on real code; its reds so far came from planted faults only.
 *
 * Promotion to the detection tag happens only when a real-tree red is recorded here, with the commit.
 * Until then this gate promises "it will not come back", not "it will find the next one".
 */

/**
 * The spacing rules of `styles.css`, written as a gate instead of a comment.
 *
 * The rule (tightened 2026-12-05): one 4-based ladder, 4 / 8 / 12 / 16 / 24 / 32, for
 * `padding`, `margin` and `gap` alike. The two named rhythms the layout needs
 * (`--panel-gap` / `--row-gap` / `--pad-row`) must resolve onto the same ladder, and the
 * gate reads their values from the token block, so a token that drifted fails.
 *
 * Before this round the file had nine spacing kinds, four of them off the ladder (2, 6, 9,
 * 10). 2px hairlines, 6px bands and 10px row padding were all "one off" values that felt
 * different in each place they appeared and meant nothing in any of them. The ladder is the
 * decision; the audit (`scripts/style-audit.mjs`) prints what is left.
 *
 * A comment cannot fail, so it cannot hold these rules: the same day this was written, two
 * handoff sentences had already gone stale in half a day, and the numbers they quoted had
 * been copied from a spreadsheet of an earlier round rather than re-read from the file.
 *
 * ## What makes this a check and not decoration
 *
 * Two failure modes were designed against, because a check that only ever passes is worse
 * than no check - it reports "nothing wrong" while having looked at nothing:
 *
 *   - "it read nothing and passed": a broken regex, an empty file, or a renamed property
 *     all produce zero violations. Guarded by the surface test below (counts must stay at
 *     the order of magnitude the file actually has) and by the negative control.
 *   - "it only looked where it wanted to": a checker that matches only the shorthand
 *     `padding:` would miss `padding-top: 7px`. Guarded by the longhand sample in the
 *     matcher control and by the injection test, which uses the real file.
 *
 * The suite is deliberately green today: its value is the day it turns red, which is the
 * moment somebody decides that `--panel-gap: 7px` looks untidy and quietly rounds it to 8.
 */

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';

type Declaration = { property: string; value: string };

type Stylesheet = { file: string; css: string };

const STYLES_FILE = 'renderer/src/styles.css';

/** `padding` and its four longhands - a checker that skipped these would miss real values. */
const PADDING = 'padding(?:-(?:top|right|bottom|left))?';
/** `gap`, `row-gap`, `column-gap`. */
const GAP = '(?:row-|column-)?gap';

/**
 * Every stylesheet under `src/`, relative to it.
 *
 * This list exists because a gate that reads one hard-coded file is blind by exactly one
 * file: the day somebody adds `theme.css` or splits the stylesheet, every assertion below
 * keeps passing while the new file is never read - the "it only looked where it wanted to"
 * failure, wearing the uniform of a green suite. So the *set* of stylesheets is asserted
 * too, and adding one turns this red until the gate is pointed at it.
 */
const stylesheetsUnderSrc = (): string[] => {
  assert.ok(REPO_ROOT, 'ASTER_REPO_ROOT is not set - run the suite through `npm test`');
  const src = path.join(REPO_ROOT, 'src');
  assert.ok(existsSync(src), `src not found at ${src}`);
  return (readdirSync(src, { recursive: true }) as string[])
    .filter((entry) => entry.endsWith('.css'))
    .map((entry) => entry.split(path.sep).join('/'))
    .sort();
};

/**
 * Every stylesheet's text, with its name, so a violation can say WHERE it is.
 *
 * The rule assertions iterate this, not one hard-coded path. An earlier version of this file
 * asserted the *set* of stylesheets while the rules still read `styles.css` directly - which
 * only moved the problem: adding `theme.css` turned that one assertion red, somebody edited
 * the expected list, everything went green, and the new file was still never checked.
 * "Remember to also point the rules at it" is a promise; iterating is a property.
 */
const readAllStylesheets = (): Stylesheet[] => {
  const files = stylesheetsUnderSrc();
  assert.ok(files.length > 0, 'no stylesheet found under src/ - the gate would check nothing');
  return files.map((file) => {
    const full = path.join(REPO_ROOT, 'src', file.split('/').join(path.sep));
    assert.ok(existsSync(full), `stylesheet listed but not found: ${full}`);
    return { file, css: readFileSync(full, 'utf8') };
  });
};

/** Run a checker over every stylesheet and prefix each hit with the file it came from. */
const acrossStylesheets = (checker: (css: string) => string[]): string[] =>
  readAllStylesheets().flatMap(({ file, css }) => checker(css).map((hit) => `${file}: ${hit}`));

const declarations = (css: string, propertyPattern: RegExp): Declaration[] => {
  // Comments first: a `/* padding: 7px */` left in place would be counted as a violation.
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const pattern = new RegExp(
    `(?<![-\\w])(${propertyPattern.source})(?:-(?:top|right|bottom|left))?\\s*:\\s*([^;{}]+)`,
    'g',
  );
  return [...withoutComments.matchAll(pattern)].map((match) => ({
    property: match[1],
    value: (match[2] ?? '').replace(/\s+/g, ' ').trim(),
  }));
};

const PADDING_DECL = new RegExp(PADDING);
const GAP_DECL = new RegExp(GAP);
const MARGIN_DECL = new RegExp('margin');

const pxValues = (value: string): number[] =>
  [...value.matchAll(/(?<![\d.])(\d+(?:\.\d+)?)px/g)].map((match) => Number(match[1]));

/**
 * The ladder, fixed 2026-12-05: one 4-based scale for `padding`, `margin` and `gap` alike.
 * Anything else is an outlier and the tests below say so by name.
 *
 * `8` is ON the ladder and `6` is not - that difference is the whole point of writing the
 * list down. Yesterday the same file was argued about with "6 looks odd" and "10 is fine",
 * and both sides had a number; only the list can settle it.
 *
 * Font-relative lengths (`em`) are deliberately NOT judged here: converting them to px would
 * stop them scaling with the text, which is why they exist. The shell has none left; the
 * carve-out stays for a page that needs one, and it should be made out loud rather than by
 * a test quietly failing.
 *
 * This gate matches by PROPERTY: only `padding`, `margin` and `gap` values are judged. It is
 * not a search for the number 14 in the file, and the difference matters - `14px` still
 * appears in `styles.css` as a column width and an icon size:
 *
 *     grid-template-columns: 14px minmax(0, 1fr) auto     a column width
 *     .icon-button svg { width: 14px; height: 14px }      an icon size
 *
 * A reader who greps for `14px` to check the ladder will find those and conclude the gate
 * missed something. It did not: neither is a gap, a padding or a margin.
 */
const LADDER = [4, 8, 12, 16, 24, 32];
const GAP_TOKENS = ['var(--panel-gap)', 'var(--row-gap)'];
// The named rhythms must resolve onto the ladder; the test below reads their values from the
// token block, so a token that drifted off the scale fails even though it is allowed by name.
const PADDING_TOKENS = ['var(--pad-row)', 'var(--panel-gap)'];
const NAMED_RHYTHMS = ['--panel-gap', '--row-gap', '--pad-row'];

const isAllowedLength = (token: string, extraTokens: string[]): boolean => {
  if (extraTokens.includes(token)) return true;
  if (token === '0' || token === 'auto') return true;
  // Leading dot is written both ways in this file (`.5em` and `0.5em`). The first version of this
  // regex required a digit before the point and flagged `.1em .3em` / `.5em` as off-ladder -
  // a false positive that would have sent somebody editing values that are perfectly fine.
  if (/^-?(?:\d+(?:\.\d+)?|\.\d+)(em|rem)$/.test(token)) return true;
  const literal = /^(\d+(?:\.\d+)?)px$/.exec(token);
  return literal !== null && LADDER.includes(Number(literal[1]));
};

const offLadder = (css: string, property: RegExp, extraTokens: string[]): string[] =>
  declarations(css, property)
    .filter((decl) =>
      decl.value
        .split(' ')
        .filter((token) => token.length > 0 && token !== '!important')
        .some((token) => !isAllowedLength(token, extraTokens)),
    )
    .map((decl) => `${decl.property}: ${decl.value}`);

const offLadderGap = (css: string): string[] => offLadder(css, GAP_DECL, GAP_TOKENS);
const offLadderPadding = (css: string): string[] => offLadder(css, PADDING_DECL, PADDING_TOKENS);
const offLadderMargin = (css: string): string[] => offLadder(css, MARGIN_DECL, []);

test('the parser reads the real file (a check that reads nothing must not pass)', () => {
  const sheets = readAllStylesheets();
  const padding = sheets.flatMap(({ css }) => declarations(css, PADDING_DECL));
  const gap = sheets.flatMap(({ css }) => declarations(css, GAP_DECL));

  // Order of magnitude, not an exact count: the file legitimately gains and loses
  // declarations. A parser that broke would fall to 0 or a handful, never to 40.
  assert.ok(padding.length >= 30, `expected at least 30 padding declarations, found ${padding.length} - the parser is not reading the file`);
  assert.ok(gap.length >= 20, `expected at least 20 gap declarations, found ${gap.length} - the parser is not reading the file`);

  // A sentinel that must be inside the text we parsed: without it, parsing a truncated
  // slice of the file would also satisfy the counts above on a different day.
  assert.ok(
    sheets.some(({ css }) => css.includes('--pad-row')),
    'the named padding rhythm --pad-row is gone; this gate is asserting against a file it no longer understands',
  );
});

test('the gate reads every stylesheet there is, not just the one it knows', () => {
  // This list is a tripwire, not the scan surface: the rules below already iterate whatever
  // `readAllStylesheets()` returns, so a NEW stylesheet is checked the moment it appears.
  // The assertion is here so that its appearance is announced instead of silently joining
  // a rule nobody reviewed.
  assert.deepEqual(
    stylesheetsUnderSrc(),
    [STYLES_FILE],
    'a stylesheet appeared or moved: the rules below already read it - review what it contains, then update this expectation',
  );
  assert.deepEqual(
    readAllStylesheets().map((sheet) => sheet.file),
    stylesheetsUnderSrc(),
    'the list and the scan disagree - the gate would pass while reading a different set of files than it advertises',
  );
});

test('the matcher control: an off-ladder value that is really there is reported, and a clean value is not', () => {
  const guilty = '.probe { padding: 0 7px; } .probe2 { padding-top: 9px; } .probe3 { gap: 5px; } .probe4 { margin: 0 0 14px; }';
  assert.deepEqual(offLadderPadding(guilty), ['padding: 0 7px', 'padding-top: 9px']);
  assert.deepEqual(offLadderGap(guilty), ['gap: 5px']);
  assert.deepEqual(offLadderMargin(guilty), ['margin: 0 0 14px']);

  // Negative control: the same checker, on values that are allowed, must report nothing.
  // Without this, a checker that flags everything would pass the assertion above.
  const innocent = '.ok { padding: 0 8px; } .ok2 { padding: 12px var(--pad-row); } .ok3 { gap: var(--row-gap); } .ok4 { gap: 0; }';
  assert.deepEqual(offLadderPadding(innocent), []);
  assert.deepEqual(offLadderGap(innocent), []);
  assert.deepEqual(offLadderMargin(innocent), []);
});

test('the named rhythms resolve onto the ladder', () => {
  const sheets = readAllStylesheets();
  const missing: string[] = [];
  for (const name of NAMED_RHYTHMS) {
    const declaration = sheets
      .flatMap(({ css }) => [...css.matchAll(new RegExp(`${name}\\s*:\\s*([^;]+);`, 'g'))])
      .map((match) => match[1].trim());
    if (declaration.length !== 1) {
      missing.push(`${name} is declared ${declaration.length} times`);
      continue;
    }
    const values = pxValues(declaration[0]);
    if (values.length !== 1 || !LADDER.includes(values[0])) {
      missing.push(`${name} resolves to ${declaration[0]}, which is not on ${LADDER.join('/')}`);
    }
  }
  assert.deepEqual(missing, [], `a spacing token drifted off the ladder: ${missing.join('; ')}`);
});

test('the ladder here is the one the gate module exports', async () => {
  // The compiled tests run from a temp directory outside the repository, so a relative static
  // import would resolve to a path that does not exist there; the specifier is fixed, but the
  // file location is not knowable at compile time.
  const url = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'check-tokens.mjs')).href;
  const gate = (await import(url)) as { LADDER: number[] };
  assert.deepEqual(LADDER, gate.LADDER, 'two ladders in one repository is one ladder nobody reads');
});

test('every gap value is a gap token or a ladder value', () => {
  const offenders = acrossStylesheets(offLadderGap);
  assert.deepEqual(
    offenders,
    [],
    `gap must be var(--panel-gap), var(--row-gap) or one of ${LADDER.join('/')}: ${offenders.join(' | ')}`,
  );
});

test('every padding value is on the ladder', () => {
  const offenders = acrossStylesheets(offLadderPadding);
  assert.deepEqual(
    offenders,
    [],
    `padding may only use ${LADDER.join('/')} (plus var(--pad-row), 0, auto and font-relative em/rem): ${offenders.join(' | ')}`,
  );
});

test('every margin value is on the ladder', () => {
  const offenders = acrossStylesheets(offLadderMargin);
  assert.deepEqual(
    offenders,
    [],
    `margin may only use ${LADDER.join('/')} (plus 0, auto and font-relative em/rem): ${offenders.join(' | ')}`,
  );
});

test('an injected violation is caught in the real file, not only in a toy string', () => {
  // Same bytes as the stylesheets on disk, plus one violation appended in memory. This is
  // how the gate was shown to be able to fail without editing src/** - the files are being
  // edited by somebody else, so a live experiment on them was not an option.
  //
  // Compared as a DELTA, not as an absolute count: "exactly one hit" and "the tree already
  // contained one identical hit" would meet on the same day, and the failure would blame the
  // injection for something the tree did. Removing the probe from the result must leave the
  // baseline untouched, whatever the baseline is.
  const real = readAllStylesheets().map((sheet) => sheet.css).join('\n');
  const probe = 'padding: 0 7px';
  const baseline = offLadderPadding(real);
  const after = offLadderPadding(`${real}\n.__probe { ${probe}; }\n`);

  assert.equal(after.length, baseline.length + 1, `the injection must add exactly one violation, got ${after.length} against a baseline of ${baseline.length}`);
  // Remove exactly ONE occurrence - the injected one sits last because it was appended. Using
  // filter() here would be the bug this test is meant to avoid: it would also delete a
  // pre-existing identical hit from the baseline and then "prove" the tree had changed.
  const injectedAt = after.lastIndexOf(probe);
  const withoutInjection = [...after.slice(0, injectedAt), ...after.slice(injectedAt + 1)];
  assert.deepEqual(
    withoutInjection,
    baseline,
    'the only difference between the two states must be the injected declaration',
  );
  assert.deepEqual(acrossStylesheets(offLadderPadding), [], 'the gate must be clean on the tree as it is, otherwise this test proves nothing');
});
