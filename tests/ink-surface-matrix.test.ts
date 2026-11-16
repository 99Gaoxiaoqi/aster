import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/**
 * @kind regression
 * Landed on a clean tree; its reds so far came from planted faults only.
 *
 * Promotion to the detection tag happens only when a real-tree red is recorded here, with the commit.
 * Until then this gate promises "it will not come back", not "it will find the next one".
 *
 * Every text tier against every surface it can be painted on.
 *
 * On 2026-11-16 five contrast failures were fixed in one pass: 1.81, 4.33, 4.67, 4.48, 4.25. Every
 * one of them sat just under 4.5, and every one appeared the same way - the words did not change,
 * the ground under them did (`--surface-secondary` was swapped for a paler colour; `--backboard-foot`
 * turned out to have been blue all along). A checker that watches text colours cannot see that. A
 * checker that watches a *table of pairs* can, because the table is recomputed from the stylesheet
 * every run.
 *
 * What this gate is: three ink tiers x five surfaces, every cell measured, and any cell below AA
 * either failing the run or naming a reviewed reason why nothing can reach it.
 *
 * What this gate is NOT: proof that no other surface exists. The table can be missing a row - but a
 * missing row is countable, so the count is asserted too. And a reason recorded in UNREACHABLE is a
 * claim a person made, not something this file can verify; when it stops being true, the gate stays
 * green. That is the honest boundary.
 */

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const STYLES = 'src/renderer/src/styles.css';
const MAIN = 'src/main/index.ts';

/** The <style> blocks inside a TypeScript source file: whole pages, not rules in a stylesheet. */
const inlineStyleBlocks = (source: string): { css: string }[] =>
  [...source.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => ({ css: m[1] }));

const read = (rel: string): string => {
  assert.ok(REPO_ROOT, 'ASTER_REPO_ROOT is not set - run the suite through `npm test`');
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
};

/** Ink tiers, by token name. Values are read from the stylesheet, never copied here. */
const INK = {
  ink: '--ink',
  muted: '--ink-muted',
  faint: '--ink-faint',
} as const;

/** Surfaces text is actually painted on, by token name. */
const SURFACE = {
  window: '--surface',
  panel: '--surface-secondary',
  plate: '--plate',
  dangerCard: '--danger-surface',
  foot: '--backboard-foot',
  backboard: '--backboard',
} as const;

/**
 * Cells allowed to fail, each with the reason nothing can reach it. A reason is a reviewed claim:
 * `faint@foot` was checked by two people (the footer renders only .foot-row and a debug TabRow,
 * built from --ink and --ink-muted). If somebody puts a `.hint` in the footer tomorrow, this file
 * stays green - the claim is what goes stale, not the arithmetic.
 */
const UNREACHABLE: Record<string, string> = {
  'faint@foot': 'the sidebar footer renders only .foot-label and .model-chip (--ink-muted) plus a debug TabRow (--ink); no faint text there',
  'faint@backboard': 'body paints --backboard and .shell (styles.css:118) paints --surface-secondary over all of it; nothing renders on the body colour itself',
};

/**
 * A rule that sets the same property twice is dead code: the second value wins and the first is never
 * seen. `check-tokens` cannot see it (it judges values, not repetition). Recorded rather than hidden,
 * because removing them is the file owner's call - but a new one must be added here deliberately.
 */
const KNOWN_DUPLICATE_PROPERTIES: Record<string, { count: number; why: string }> = {
  'src/renderer/src/styles.css::.topbar|background': {
    count: 2,
    why: 'L134 --backboard-top then L135 --scrim-top. Not a fallback: both are var() references, and a var() that fails to resolve invalidates its own declaration instead of falling back to the earlier one - so L134 is dead. Removal is Walter\'s call; recorded so it stays visible.',
  },
  'src/renderer/src/styles.css::.page|background': {
    count: 2,
    why: 'L316 --backboard-top then L317 --surface-secondary. Same shape and the same reason as .topbar; L316 is dead.',
  },
};

/** Three tiers x six surfaces. Adding either kind of key must change this number on purpose. */
const EXPECTED_CELLS = 18;

const AA_NORMAL = 4.5;

/**
 * One declaration per token, value read to the semicolon and stripped of any trailing comment.
 * Walter writes the reason for a colour on the same line, so a regex that stops at the line end would
 * swallow `/* ... : ... *\/` into the value; one that stops at `;` does not.
 */
const declaredValues = (css: string, name: string): string[] => {
  const pattern = new RegExp(name.replace(/-/g, '\\-') + '\\s*:\\s*([^;]+);', 'g');
  return [...css.matchAll(pattern)].map((m) => m[1].split('/*')[0].trim().toLowerCase());
};

const resolveToken = (css: string, name: string): string => {
  const values = declaredValues(css, name);
  assert.equal(values.length, 1, `${name} is declared ${values.length} times in ${STYLES}; a token with two values has no value`);
  assert.match(values[0], /^#[0-9a-f]{6}$/, `${name} resolves to '${values[0]}', which is not a six-digit hex colour`);
  return values[0];
};

const channelLuminance = (value: number): number => {
  const c = value / 255;
  return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
};

const luminance = (hex: string): number => {
  const [r, g, b] = [1, 3, 5].map((i) => channelLuminance(parseInt(hex.slice(i, i + 2), 16)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

const contrast = (foreground: string, background: string): number => {
  const a = luminance(foreground);
  const b = luminance(background);
  const lighter = Math.max(a, b);
  const darker = Math.min(a, b);
  return (lighter + 0.05) / (darker + 0.05);
};

test('the contrast arithmetic is right, on a pair that failed and a pair that passed', () => {
  // Guilty: the white badge on pale pink that started this thread.
  assert.equal(contrast('#ffffff', '#ffb5bd').toFixed(2), '1.67');
  // Innocent: body text on the window surface.
  assert.equal(contrast('#2e445e', '#ffffff').toFixed(2), '9.98');
  // Symmetric, because a contrast ratio has no direction.
  assert.equal(contrast('#ffffff', '#ffb5bd').toFixed(2), contrast('#ffb5bd', '#ffffff').toFixed(2));
});

test('every token the matrix names resolves to exactly one colour', () => {
  const css = read(STYLES);
  for (const name of [...Object.values(INK), ...Object.values(SURFACE)]) {
    resolveToken(css, name);
  }

  // A name that is not declared must fail rather than be skipped: an empty resolution would make
  // the whole matrix pass by measuring nothing.
  assert.throws(() => resolveToken(css, '--no-such-token'), /declared 0 times/);
});

test('the matrix has no unexplained cell below AA', () => {
  const css = read(STYLES);
  const inkValues = Object.entries(INK).map(([tier, name]) => [tier, resolveToken(css, name)] as const);
  const surfaceValues = Object.entries(SURFACE).map(([surface, name]) => [surface, resolveToken(css, name)] as const);

  const failures: string[] = [];
  for (const [tier, ink] of inkValues) {
    for (const [surface, plate] of surfaceValues) {
      const key = `${tier}@${surface}`;
      const ratio = contrast(ink, plate);
      if (ratio >= AA_NORMAL) continue;
      if (UNREACHABLE[key] !== undefined) continue;
      failures.push(`${key}: ${ink} on ${plate} = ${ratio.toFixed(2)}:1 (AA needs ${AA_NORMAL})`);
    }
  }

  assert.deepEqual(failures, [], `text tiers below AA on a reachable surface:\n  ${failures.join('\n  ')}`);
});

/**
 * A surface the matrix measures must be a surface something paints. `--backboard-side` lost its last
 * consumer on 2026-11-16 (six rules moved to --surface-secondary) and became a token with no surface
 * at all - measuring "the contrast of text on it" would be choosing a colour for ground that does
 * not exist. Kept separate from UNREACHABLE on purpose: unreachable means "a real surface nothing
 * writes on", this means "not a surface".
 */
const consumerCount = (css: string, name: string): number => {
  const pattern = new RegExp('var\\(\\s*' + name.replace(/-/g, '\\-') + '\\s*\\)', 'g');
  return [...css.matchAll(pattern)].length;
};

test('every surface the matrix measures is still painted by something', () => {
  const css = read(STYLES);
  const orphaned = Object.entries(SURFACE)
    .filter(([, token]) => consumerCount(css, token) === 0)
    .map(([surface, token]) => `${surface} (${token}) has no var() consumer - it is not a surface any more, remove its column`);

  assert.deepEqual(orphaned, [], orphaned.join('\n'));
});

type Duplicate = { key: string; count: number };

const duplicatePropertyDeclarations = (css: string, rel: string): Duplicate[] => {
  const found = new Map<string, number>();
  for (const block of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selector = block[1].trim().replace(/\s+/g, ' ');
    const counts = new Map<string, number>();
    for (const declaration of block[2].split(';')) {
      const property = /^\s*([a-z-]+)\s*:/.exec(declaration);
      if (property === null) continue;
      counts.set(property[1], (counts.get(property[1]) ?? 0) + 1);
    }
    for (const [property, count] of counts) {
      if (count < 2) continue;
      const key = rel + '::' + selector + '|' + property;
      found.set(key, count);
    }
  }
  return [...found.entries()].map(([key, count]) => ({ key, count }));
};

/** Every surface that carries CSS: the stylesheet and the two inline pages in the main process. */
const cssSurfaces = (): { rel: string; css: string }[] => [
  { rel: STYLES, css: read(STYLES) },
  ...inlineStyleBlocks(read(MAIN)).map((block, index) => ({ rel: MAIN + '#' + (index + 1), css: block.css })),
];

test('no rule sets the same property twice unless it is recorded, with the recorded count', () => {
  const duplicates = cssSurfaces().flatMap(({ rel, css }) => duplicatePropertyDeclarations(css, rel));
  const byKey = new Map(duplicates.map((d) => [d.key, d.count]));

  const unrecorded = duplicates
    .filter((d) => KNOWN_DUPLICATE_PROPERTIES[d.key] === undefined)
    .map((d) => d.key + ' (' + d.count + 'x)');
  assert.deepEqual(unrecorded, [], 'rules set a property twice (the later value wins, the earlier is dead):\n  ' + unrecorded.join('\n  '));

  // A recorded key also records how many times it repeats: two duplicates and three duplicates are
  // different facts, and the first is what somebody "helpfully" adds a third line to.
  const wrongCount = Object.entries(KNOWN_DUPLICATE_PROPERTIES)
    .filter(([key, expected]) => byKey.has(key) && byKey.get(key) !== expected.count)
    .map(([key, expected]) => key + ' now repeats ' + byKey.get(key) + 'x, recorded as ' + expected.count + 'x');
  assert.deepEqual(wrongCount, [], 'a recorded duplicate changed how many times it repeats:\n  ' + wrongCount.join('\n  '));

  const stale = Object.keys(KNOWN_DUPLICATE_PROPERTIES).filter((key) => !byKey.has(key));
  assert.deepEqual(stale, [], 'KNOWN_DUPLICATE_PROPERTIES names rules that no longer duplicate:\n  ' + stale.join('\n  '));
});

test('the cell count is stated, so a new tier or a new surface cannot be added quietly', () => {
  const actual = Object.keys(INK).length * Object.keys(SURFACE).length;
  assert.equal(
    actual,
    EXPECTED_CELLS,
    `the matrix now has ${actual} cells; update EXPECTED_CELLS and add the new cell with a measured value or a reviewed reason`,
  );

  // Every recorded exception must still name a cell that exists - a stale reason would silently
  // excuse nothing while looking like coverage.
  for (const key of Object.keys(UNREACHABLE)) {
    assert.ok(
      key in Object.fromEntries(Object.keys(INK).flatMap((t) => Object.keys(SURFACE).map((s) => [`${t}@${s}`, true]))),
      `UNREACHABLE names '${key}', which is not a cell in the matrix`,
    );
  }
});
