import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/**
 * @kind detection
 * Went red on the real tree: three inline copies had drifted from styles.css on 2026-11-16, and it returned to green once both sides matched.
 *
 * Promotion to the detection tag happens only when a real-tree red is recorded here, with the commit.
 * Until then this gate promises "it will not come back", not "it will find the next one".
 */

/**
 * The palette now lives in three places, and only one of them is the source of truth.
 *
 * On 2026-11-16 the light palette landed in `styles.css`, and the two inline pages in
 * `src/main/index.ts` were converted to copy it: each block declares its own `:root` and the
 * body above it references those variables. At the moment of writing all 21 inline colour
 * declarations are byte-identical to `styles.css`.
 *
 * That agreement is the whole point, and it is also the risk: nothing makes it stay true. The
 * next palette change will land in `styles.css` (that is the file the token gate reads), the two
 * inline pages will keep the old values, and the app will be half one palette and half another -
 * which is exactly the fault that made this conversion necessary in the first place.
 *
 * So this gate does not re-check what the token gate already covers (colour literals, font-size
 * and radius whitelists). It checks the one thing nobody else can see: **are the copies still
 * copies?** Same names, same values, and the surface is found rather than remembered.
 */

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const STYLES = 'src/renderer/src/styles.css';
const MAIN = 'src/main/internal-pages.ts';
// #116: the palette and the history page moved out of the root. The scan surface is explicit: a page
// that moves again has to be added here, and a scan that finds fewer blocks than this list says so.
const TOKENS = 'src/main/protocol/page-tokens.ts';
const INLINE_PAGES = [MAIN, 'src/main/protocol/pages/history.ts'];

const read = (rel: string): string => {
  assert.ok(REPO_ROOT, 'ASTER_REPO_ROOT is not set - run the suite through `npm test`');
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
};

type Decl = { name: string; value: string };

const hexDecls = (source: string): Decl[] =>
  [...source.matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\s*;/g)].map((m) => ({
    name: m[1],
    value: m[2].toLowerCase(),
  }));

const inlineBlocks = (source: string): string[] =>
  [...source.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]);

const rootOf = (block: string): string | null => {
  const m = /:root\s*\{([\s\S]*?)\}/.exec(block);
  return m === null ? null : m[1];
};

/**
 * The palettes, per theme.
 *
 * Two live in one file now: light is the `:root` block, dark is `[data-theme='dark']`. A copy is compared
 * against the block it claims to be - an inline page's `:root` against light, its
 * `@media (prefers-color-scheme: dark)` block against dark - because comparing a dark copy against light
 * would report drift every time, and a gate that always cries is a gate nobody reads.
 */
const paletteFor = (css: string, header: RegExp): Map<string, string> => {
  const block = header.exec(css);
  return new Map(hexDecls((block?.[1] ?? '') + ';').map((decl) => [decl.name, decl.value]));
};

/**
 * The one rule, as a pure function so it can be tested against samples it has never seen in a
 * file. Returns one readable problem per bad declaration, empty when the copies are copies.
 */
const parityProblems = (palette: Map<string, string>, copies: Decl[]): string[] => {
  const problems: string[] = [];
  for (const copy of copies) {
    const truth = palette.get(copy.name);
    if (truth === undefined) {
      problems.push(`${copy.name} is declared inline as ${copy.value} but no such variable exists in ${STYLES}`);
      continue;
    }
    if (truth !== copy.value) {
      problems.push(`${copy.name} is ${copy.value} inline but ${truth} in ${STYLES}`);
    }
  }
  return problems;
};

/**
 * Floors, one per surface - and the counting convention, because without it these four numbers read as
 * mysteries the next time somebody refactors.
 *
 * **What is counted**: `hexDecls` counts *declarations whose value contains a `#xxx` literal* inside a
 * `:root` (or the dark `@media :root`) block. It is not "hex occurrences in the block" and not "custom
 * properties declared": PAGE_TOKENS holds 34 token names but 43 `#xxx` declarations across its two
 * themes, and those two numbers are answers to different questions.
 *
 * **What these numbers are**: today's shape, not targets. Four floors, never a sum: a sum would let
 * PAGE_TOKENS cover for an inline block that had lost every colour, which is the failure this file
 * exists to catch. Lowering one is allowed when the palette legitimately shrinks - say why in the same
 * commit, or the next reader cannot tell a design change from a gate loosened to go green.
 *
 * **Who guards which kind of loss** (measured, not assumed):
 *   1. a hex declaration's value drifts        -> the last scan in this file, byte for byte
 *   2. the count of hex declarations drops     -> the floor below
 *   3. a token that is still referenced goes   -> the use site (`radius-step`, `font-step` in
 *                                                 check-tokens): an unresolvable `var()` is judged as
 *                                                 its own text, which is not a step
 *   4. a token that nothing references goes    -> nothing, today. That set is empty: all 34 names in
 *                                                 PAGE_TOKENS are referenced somewhere in `src/`, so a
 *                                                 gate for it would be permanently green, and a gate that
 *                                                 can never fail teaches people to ignore gates.
 */
const TOKENS_LIGHT_FLOOR = 21;
const TOKENS_DARK_FLOOR = 22;

/** The shared token constant every generated page prefixes its own CSS with. */
const pageTokensOf = (source: string): string => {
  const m = /const PAGE_TOKENS = `([\s\S]*?)`/.exec(source);
  return m?.[1] ?? '';
};

/**
 * Colour that is written down instead of referenced.
 *
 * The properties are the ones a page paints with; the rule is not "do not use `background`" - a page must
 * be allowed to say `background: var(--surface)` - it is "do not name a colour". So a declaration of one
 * of these properties is a problem unless its value starts with `var(`, and any hex, rgb(), rgba(),
 * hsl() or hsla() anywhere in the block is a problem on its own.
 *
 * What this does **not** prove: that no colour reaches the page by another road. A style attribute
 * built in TypeScript, a class defined elsewhere, an inline SVG fill set at runtime - none of those
 * pass through here. It is the evidence that the page no longer owns a palette, not a proof that the
 * page cannot paint.
 */
const darkBlock = (block: string): string | null => {
  const media = /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{([\s\S]*?)\n\s*\}/.exec(block);
  return media?.[1] ?? null;
};

/**
 * A block that starts by borrowing the shared table instead of carrying its own `:root`.
 *
 * Two prefixes are legitimate: `$ {PAGE_TOKENS}` (no scale) and `$ {pageTokens(scale)}` (#46 S2b). The
 * second is the only one a generated page may use now - it is the one that applies the user's setting -
 * but the check below accepts both so a red here means "this block owns its palette", not "the prefix
 * spelling moved".
 */
const BORROW_PREFIX = /^\s*\$\{(?:PAGE_TOKENS|pageTokens\()/;
const borrowedBlock = (block: string): boolean => BORROW_PREFIX.test(block);

/** Values that name no colour: they inherit or erase one, so they are not a palette in disguise. */
const NEUTRAL = new Set(['inherit', 'transparent', 'currentcolor', 'none', 'initial', 'unset', 'revert']);

const PAINT_PROPERTY = /(?:^|[;{\s])(color|background(?:-color)?|border(?:-[a-z]+)?-color|fill|stroke)\s*:\s*([^;}]*(?:;|\}))/g;
const COLOUR_FUNCTION = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\bhsla?\(/g;

const colourProblems = (css: string): string[] => {
  const problems: string[] = [];
  for (const match of css.matchAll(COLOUR_FUNCTION)) problems.push(`names a colour literal: ${match[0]}`);
  for (const match of css.matchAll(PAINT_PROPERTY)) {
    const value = (match[2] ?? '').trim();
    const named = value.replace(/[;}]$/, '').trim().toLowerCase();
    if (!named.startsWith('var(') && !NEUTRAL.has(named)) problems.push(`${match[1]} is set to ${value.replace(/[;}]$/, '')}`);
  }
  return problems;
};

test('the inline pages are found, not remembered', () => {
  const blocks = INLINE_PAGES.flatMap((rel) => inlineBlocks(read(rel)));

  // A regex that stops matching would otherwise report "zero blocks, zero problems, pass".
  assert.equal(blocks.length, 2, `expected 2 inline <style> blocks across ${INLINE_PAGES.join(', ')}, found ${blocks.length}`);

  // There is no "owning" kind left. S1 moved the history page onto the shared constant, and #46 S2b moved
  // the unknown-address page, which was the last block carrying its own palette. The old "exactly one of
  // each" check had nothing left to count, so it is replaced by what it was protecting: **no block may
  // go back to owning a palette**. A page that flips back shows up here instead of passing quietly.
  const owning = blocks.filter((block) => !borrowedBlock(block));
  assert.deepEqual(
    owning.map((block) => block.trimStart().slice(0, 60)),
    [],
    `every inline <style> block in ${MAIN} must open with pageTokens(...); these do not`,
  );

  for (const [index, block] of blocks.entries()) {
    assert.equal(
      rootOf(block),
      null,
      `inline block ${index + 1} in ${MAIN} declares its own :root - its palette is PAGE_TOKENS now, and a copy here is the drift this gate exists for`,
    );
  }

  const tokens = pageTokensOf(read(TOKENS));
  const darkAt = tokens.indexOf('@media (prefers-color-scheme: dark)');
  assert.ok(darkAt > 0, 'PAGE_TOKENS no longer carries a dark block');
  const lightTokens = hexDecls(tokens.slice(0, darkAt));
  const darkTokens = hexDecls(tokens.slice(darkAt));
  assert.ok(
    lightTokens.length >= TOKENS_LIGHT_FLOOR,
    `PAGE_TOKENS declares only ${lightTokens.length} light colours (floor ${TOKENS_LIGHT_FLOOR}) - it is the palette now, so a shrink here means the regex or the palette moved`,
  );
  assert.ok(
    darkTokens.length >= TOKENS_DARK_FLOOR,
    `PAGE_TOKENS declares only ${darkTokens.length} dark colours (floor ${TOKENS_DARK_FLOOR}) - same reading`,
  );
});

test('every inline colour declaration is still a copy of the palette', () => {
  const css = read(STYLES);
  const light = paletteFor(css, /:root\s*\{([\s\S]*?)\}/);
  const dark = paletteFor(css, /\[data-theme='dark'\]\s*\{([\s\S]*?)\}/);
  assert.ok(light.size >= 30, `${STYLES} declares only ${light.size} light colour variables - is this still the palette?`);
  assert.ok(dark.size >= 20, `${STYLES} declares only ${dark.size} dark colour variables - the dark palette is gone`);

  const problems = INLINE_PAGES.flatMap((rel) => inlineBlocks(read(rel))).flatMap((block, index) => {
    if (borrowedBlock(block)) {
      // Its palette is PAGE_TOKENS, checked by the scan in the last test; here it must only not carry
      // colours of its own beside it.
      return colourProblems(block.replace(BORROW_PREFIX, '')).map((problem) => `block ${index + 1}: ${problem}`);
    }
    const lightProblems = parityProblems(light, hexDecls(rootOf(block) ?? ''));
    const darkMedia = /@media\s*\(prefers-color-scheme:\s*dark\)\s*\{([\s\S]*?)\n\s*\}/.exec(block);
    // A static page with no dark block stays white inside a dark app - exactly the fault this file
    // exists to make visible, so its absence is a problem and not a pass.
    if (darkMedia === null) {
      return [...lightProblems, `inline block ${index + 1} has no @media (prefers-color-scheme: dark) block`];
    }
    return [...lightProblems, ...parityProblems(dark, hexDecls(darkMedia[1] ?? ''))];
  });

  assert.deepEqual(
    problems,
    [],
    `the inline pages have drifted from ${STYLES}:\n  ${problems.join('\n  ')}`,
  );
});

test('the inline pages declare the scheme they actually paint', () => {
  const blocks = INLINE_PAGES.flatMap((rel) => inlineBlocks(read(rel))).filter((block) => !borrowedBlock(block));
  // The borrowed block inherits the scheme from PAGE_TOKENS; that one has to say `light` instead.
  assert.match(pageTokensOf(read(TOKENS)), /color-scheme\s*:\s*light/, 'PAGE_TOKENS no longer paints light');
  for (const [index, block] of blocks.entries()) {
    const scheme = /color-scheme\s*:\s*([^;}\n]+)/.exec(block);
    assert.ok(scheme !== null, `inline block ${index + 1} in ${MAIN} declares no color-scheme`);
    assert.equal(
      scheme[1].trim(),
      'light',
      `inline block ${index + 1} in ${MAIN} paints ${scheme[1].trim()} while the palette is light`,
    );
  }
});

/**
 * What used to be the history page's rule is now every inline page's rule: no colours of its own, and the
 * palette coming from the shared constant. The history page got here in S1 (`$ {PAGE_TOKENS}`), the
 * unknown-address page in #46 S2b (`$ {pageTokens(...)}`); the scope is "pages that participate in
 * scaling", which is both of them, not overlays (they have no `<style>` block in this file).
 */
test('the inline pages own no palette: each prefixes pageTokens and names no colour', () => {
  const blocks = INLINE_PAGES.flatMap((rel) => inlineBlocks(read(rel)));
  assert.equal(blocks.length, 2, `expected 2 inline <style> blocks in ${MAIN}, found ${blocks.length}`);

  for (const [index, block] of blocks.entries()) {
    assert.ok(borrowedBlock(block), `inline block ${index + 1} does not prefix the shared token table`);
    const problems = colourProblems(block.replace(BORROW_PREFIX, ''));
    assert.deepEqual(problems, [], `inline block ${index + 1} still names colours of its own: ` + problems.join(' | '));
  }

  // Positive control: the checker must fail on the thing it claims to catch, or the empty list above
  // means "found nothing" rather than "nothing there".
  assert.deepEqual(colourProblems('article { border-radius: 12px; color: #ff0000; }'), [
    'names a colour literal: #ff0000',
    'color is set to #ff0000',
  ]);
  assert.deepEqual(colourProblems('body { color: var(--ink); background: rgba(0, 0, 0, .4); }'), [
    'names a colour literal: rgba(',
    'background is set to rgba(0, 0, 0, .4)',
  ]);
});

/** The token names the shared table declares - the set a page must not re-declare. */
const tokenNamesOf = (tokens: string): Set<string> =>
  new Set([...tokens.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((match) => match[1] ?? ''));

/**
 * A page re-declaring a token the shared table owns is the drift this gate exists for, even when its
 * value happens to match today: the copy is what goes stale on the next palette change. The scan is by
 * name and not by selector, because `--ink: ...` under `.something` is still a page-owned copy.
 *
 * The rule is not "no custom properties at all": a page may declare its own local variables
 * (`--row-gap: 8px`), and #46's scale reaches the page as a declaration in the shared table, not here.
 */
test('an inline page does not re-declare a token the shared table owns', () => {
  const tokens = tokenNamesOf(pageTokensOf(read(TOKENS)));
  assert.ok(tokens.has('--ink') && tokens.has('--font-scale'), 'the token name set did not parse');

  const problems: string[] = [];
  for (const [index, block] of INLINE_PAGES.flatMap((rel) => inlineBlocks(read(rel))).entries()) {
    const body = block.replace(BORROW_PREFIX, '');
    for (const match of body.matchAll(/(--[a-z0-9-]+)\s*:/g)) {
      if (tokens.has(match[1] ?? '')) problems.push(`block ${index + 1} re-declares ${match[1]}`);
    }
  }
  assert.deepEqual(problems, [], 'these declarations belong in PAGE_TOKENS, not in the page:\n  ' + problems.join('\n  '));

  // Positive control: the matcher must see a planted copy, or the empty list means "found nothing".
  assert.deepEqual(
    [...'--ink: #fff; --row-gap: 8px;'.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((match) => match[1]).filter((name) => tokens.has(name ?? '')),
    ['--ink'],
  );
});

test('the parity matcher fails on the guilty sample and passes the innocent one', () => {
  const palette = new Map([
    ['--backboard', '#f5f5f5'],
    ['--ink', '#2e445e'],
  ]);

  // Guilty: right name, old value. This is what a palette change looks like from here.
  assert.deepEqual(parityProblems(palette, [{ name: '--backboard', value: '#080b12' }]), [
    '--backboard is #080b12 inline but #f5f5f5 in src/renderer/src/styles.css',
  ]);

  // Guilty: a name that no longer exists upstream.
  assert.deepEqual(parityProblems(palette, [{ name: '--gone', value: '#ffffff' }]), [
    `--gone is declared inline as #ffffff but no such variable exists in ${STYLES}`,
  ]);

  // Innocent: an exact copy, and case is not a way to differ.
  assert.deepEqual(
    parityProblems(palette, [
      { name: '--backboard', value: '#f5f5f5' },
      { name: '--ink', value: '#2e445e' },
    ]),
    [],
  );
});

/**
 * A palette copied into a **TypeScript file that is not index.ts**.
 *
 * The two checks above read `<style>` blocks in `index.ts`, which was the whole surface on the day they
 * were written. It is not any more: a page renderer can carry its own `:root`, or a shared
 * `PAGE_TOKENS` constant can be extracted - and both would be invisible to a scan that only looks for
 * `<style>` in one file. Meanwhile `check-tokens` reads `styles.css` and sees a clean sheet.
 *
 * So this scans every `.ts`/`.tsx` under `src` for `:root { ... }` declarations and compares them to the
 * palette the same way. It does not say "do not copy" - it says **if you copy, the copy is checked**, and
 * the difference between a checked copy and an invisible one is the whole of this file.
 */
const walkSources = (dir: string): string[] => {
  const absolute = path.join(REPO_ROOT, dir);
  return fs.readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) return walkSources(rel);
    return /\.(ts|tsx)$/.test(entry.name) ? [rel] : [];
  });
};

test('a palette copied into any source file is compared against the stylesheet', () => {
  const css = read(STYLES);
  const light = paletteFor(css, /:root\s*\{([\s\S]*?)\}/);
  const dark = paletteFor(css, /\[data-theme='dark'\]\s*\{([\s\S]*?)\}/);
  const problems: string[] = [];
  let copies = 0;
  let files = 0;

  for (const rel of walkSources('src')) {
    if (rel.endsWith('.d.ts')) continue;
    const source = read(rel);
    const roots = [...source.matchAll(/:root\s*\{([\s\S]*?)\}/g)];
    if (roots.length === 0) continue;
    files += 1;
    for (const root of roots) {
      const decls = hexDecls(root[1] + ';');
      // Which palette this block claims to be: one that sits inside a
      // `@media (prefers-color-scheme: dark)` block is a dark copy, everything else is light. The
      // marker is looked for in the text just before the block, not in the whole file — a file holds
      // both, and judging the whole file would compare every copy against the wrong palette.
      const before = source.slice(Math.max(0, (root.index ?? 0) - 400), root.index ?? 0);
      const isDark = /@media\s*\(prefers-color-scheme:\s*dark\)[\s\S]*$/.test(before);
      copies += decls.length;
      for (const problem of parityProblems(isDark ? dark : light, decls)) problems.push(rel + ': ' + problem);
    }
  }

  // A scan that found nothing is not agreement. Today at least index.ts carries a palette copy.
  assert.ok(files >= 1 && copies >= 20, 'the scan found ' + copies + ' declarations in ' + files + ' file(s); if the palette moved, this check is stale');
  assert.deepEqual(problems, [], 'a copied palette has drifted from ' + STYLES + ':\n  ' + problems.join('\n  '));
});
