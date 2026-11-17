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
const MAIN = 'src/main/index.ts';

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

const SURFACE_FLOOR = 20;

test('the inline pages are found, not remembered', () => {
  const blocks = inlineBlocks(read(MAIN));

  // A regex that stops matching would otherwise report "zero blocks, zero problems, pass".
  assert.equal(blocks.length, 2, `expected 2 inline <style> blocks in ${MAIN}, found ${blocks.length}`);

  for (const [index, block] of blocks.entries()) {
    assert.ok(
      rootOf(block) !== null,
      `inline block ${index + 1} in ${MAIN} has no :root - its variables come from somewhere this gate cannot see`,
    );
  }

  const copies = blocks.flatMap((block) => hexDecls(rootOf(block) ?? ''));
  assert.ok(
    copies.length >= SURFACE_FLOOR,
    `only ${copies.length} colour declarations found across the inline blocks (floor ${SURFACE_FLOOR}) - the declaration regex has probably drifted, not the pages`,
  );
});

test('every inline colour declaration is still a copy of the palette', () => {
  const css = read(STYLES);
  const light = paletteFor(css, /:root\s*\{([\s\S]*?)\}/);
  const dark = paletteFor(css, /\[data-theme='dark'\]\s*\{([\s\S]*?)\}/);
  assert.ok(light.size >= 30, `${STYLES} declares only ${light.size} light colour variables - is this still the palette?`);
  assert.ok(dark.size >= 20, `${STYLES} declares only ${dark.size} dark colour variables - the dark palette is gone`);

  const problems = inlineBlocks(read(MAIN)).flatMap((block, index) => {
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
  const blocks = inlineBlocks(read(MAIN));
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

test('the parity matcher fails on the guilty sample and passes the innocent one', () => {
  const palette = new Map([
    ['--backboard', '#bdd9fa'],
    ['--ink', '#2e445e'],
  ]);

  // Guilty: right name, old value. This is what a palette change looks like from here.
  assert.deepEqual(parityProblems(palette, [{ name: '--backboard', value: '#080b12' }]), [
    '--backboard is #080b12 inline but #bdd9fa in src/renderer/src/styles.css',
  ]);

  // Guilty: a name that no longer exists upstream.
  assert.deepEqual(parityProblems(palette, [{ name: '--gone', value: '#ffffff' }]), [
    `--gone is declared inline as #ffffff but no such variable exists in ${STYLES}`,
  ]);

  // Innocent: an exact copy, and case is not a way to differ.
  assert.deepEqual(
    parityProblems(palette, [
      { name: '--backboard', value: '#bdd9fa' },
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
