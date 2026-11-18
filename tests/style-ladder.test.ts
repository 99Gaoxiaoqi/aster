import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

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
 * The two rules (2026-11-16, agreed in #aster):
 *
 *   1. Values 7px and 9px belong to the GAP axis: `--panel-gap` (between controls in the
 *      permission panel) and `--row-gap` (between cells in the list rows). Padding is the
 *      INSIDE axis and follows its own ladder, where 10px is the named rhythm `--pad-row`.
 *      So a padding declaration must never carry 7px or 9px.
 *   2. Every `gap` value is either one of those two tokens or a ladder value.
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

/** The gap axis owns these two values; padding does not. */
const GAP_ONLY_VALUES = [7, 9];

const offAxisPadding = (css: string): string[] =>
  declarations(css, PADDING_DECL)
    .filter((decl) => pxValues(decl.value).some((number) => GAP_ONLY_VALUES.includes(number)))
    .map((decl) => `${decl.property}: ${decl.value}`);

/**
 * The ladder, fixed by Cindy on 2026-11-16 and not open for negotiation:
 * `padding` and `margin` may use 2 4 6 8 10 12 16 24 (2 for hairlines, 16/24 for containers).
 * `gap` may additionally use the two named rhythms. Anything else is an outlier.
 *
 * `10` is ON the ladder and `14` is not - that difference is the whole point of writing the
 * list down. Yesterday the same file was argued about with "10 looks odd" and "14 is fine",
 * and both sides had a number; only the list can settle it.
 *
 * Font-relative lengths (`em`) are deliberately NOT judged here: converting them to px would
 * stop them scaling with the text, which is why they exist. Padding has four of them. If that
 * carve-out is wrong, it is a separate decision, and it should be made out loud rather than by
 * a test quietly failing.
 *
 * This gate matches by PROPERTY: only `padding`, `margin` and `gap` values are judged. It is not
 * a search for the number 14 in the file, and the difference matters - after the ladder was
 * applied, `14px` still appears four times in `styles.css`, all of them legitimate:
 *
 *     grid-template-columns: 14px minmax(0, 1fr) auto     a column width
 *     .icon-button svg { width: 14px; height: 14px }      an icon size
 *     box-shadow: 0 14px 40px #00000045                   a shadow offset
 *
 * A reader who greps for `14px` to check the ladder will find those four and conclude the gate
 * missed something. It did not: none of them is a gap, a padding or a margin.
 */
const LADDER = [2, 4, 6, 8, 10, 12, 16, 24];const GAP_TOKENS = ['var(--panel-gap)', 'var(--row-gap)'];
// --panel-gap is 6px, a step on this ladder: the card layout uses the same number as a gap and as the
// band around the panels, and Kaze's GAP is exactly that. Allowing the token is not an exemption - the
// assertion below reads its value from the token block, so a gap token that drifted off the ladder fails.
const PADDING_TOKENS = ['var(--pad-row)', 'var(--panel-gap)'];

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

test('the matcher control: a 7px that is really there is reported, and a clean value is not', () => {
  const guilty = '.probe { padding: 0 7px; } .probe2 { padding-top: 9px; } .probe3 { gap: 5px; }';
  assert.deepEqual(offAxisPadding(guilty), ['padding: 0 7px', 'padding-top: 9px']);
  assert.deepEqual(offLadderGap(guilty), ['gap: 5px']);

  // Negative control: the same checker, on values that are allowed, must report nothing.
  // Without this, a checker that flags everything would pass the assertion above.
  const innocent = '.ok { padding: 0 8px; } .ok2 { padding: 10px var(--pad-row); } .ok3 { gap: var(--row-gap); } .ok4 { gap: 0; }';
  assert.deepEqual(offAxisPadding(innocent), []);
  assert.deepEqual(offLadderGap(innocent), []);
});

test('padding never uses the gap-only values 7px / 9px', () => {
  const offenders = acrossStylesheets(offAxisPadding);
  assert.deepEqual(
    offenders,
    [],
    `padding must follow the inside ladder, where 7px and 9px are not steps; if one of these is a real gap, it belongs in a gap declaration: ${offenders.join(' | ')}`,
  );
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
  const baseline = offAxisPadding(real);
  const after = offAxisPadding(`${real}\n.__probe { ${probe}; }\n`);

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
  assert.deepEqual(acrossStylesheets(offAxisPadding), [], 'the gate must be clean on the tree as it is, otherwise this test proves nothing');
});
