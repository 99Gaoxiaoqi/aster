import assert from 'node:assert/strict';
import fs from 'node:fs';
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
 * The one colour that is not in a stylesheet.
 *
 * `BrowserWindow` takes a `backgroundColor` so the window can paint something before the renderer
 * has drawn a single pixel. It cannot be a CSS variable - the option is read by the main process,
 * where no cascade exists - so it is a literal, and on 2026-11-16 it was the last dark value left
 * in the app: the palette had gone light everywhere the user could look, and opening a window
 * still flashed `#080b12`.
 *
 * No other gate can see it. The token gate reads `styles.css` and the inline `<style>` blocks;
 * this value lives in neither. So the rule here is not "no literals" (a literal is unavoidable)
 * but "the literal must be one of the palette's own values" - which makes it a copy that can be
 * checked, instead of a colour that lives on its own.
 *
 * Scope is `src/main` on purpose: the renderer paints data-driven colours (`tab.color`), and
 * those are values from the model, not decisions from the palette.
 */

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const STYLES = 'src/renderer/src/styles.css';

const read = (rel: string): string => {
  assert.ok(REPO_ROOT, 'ASTER_REPO_ROOT is not set - run the suite through `npm test`');
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
};

const mainSources = (): { rel: string; text: string }[] => {
  assert.ok(REPO_ROOT, 'ASTER_REPO_ROOT is not set - run the suite through `npm test`');
  const root = path.join(REPO_ROOT, 'src', 'main');
  const out: { rel: string; text: string }[] = [];
  const walk = (dir: string): void => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith('.ts')) {
        out.push({ rel: path.relative(REPO_ROOT, full).split(path.sep).join('/'), text: fs.readFileSync(full, 'utf8') });
      }
    }
  };
  walk(root);
  return out;
};

type WindowSurface = { rel: string; value: string; literal: boolean };

const windowSurfaces = (sources: { rel: string; text: string }[]): WindowSurface[] => {
  const found: WindowSurface[] = [];
  for (const source of sources) {
    for (const m of source.text.matchAll(/backgroundColor\s*:\s*([^,\n}]+)/g)) {
      const raw = m[1].trim();
      const literal = /^'(#[0-9a-fA-F]{3,8})'$/.exec(raw) ?? /^"(#[0-9a-fA-F]{3,8})"$/.exec(raw);
      found.push({ rel: source.rel, value: literal === null ? raw : literal[1].toLowerCase(), literal: literal !== null });
    }
  }
  return found;
};

/** Pure so the matcher itself can be tested against values no file contains. */
const paletteProblems = (palette: Set<string>, surfaces: WindowSurface[]): string[] => {
  const problems: string[] = [];
  for (const surface of surfaces) {
    if (!surface.literal) {
      problems.push(`${surface.rel}: backgroundColor is ${surface.value}, not a literal - the value cannot be checked against the palette`);
      continue;
    }
    if (!palette.has(surface.value)) {
      problems.push(`${surface.rel}: backgroundColor ${surface.value} is not a value declared in ${STYLES}`);
    }
  }
  return problems;
};

/**
 * The palette, per theme.
 *
 * Two palettes now live in one file, so "a declared value" has to be read per block: light is the
 * `:root` block, dark is `[data-theme='dark']`. A window background may be either - a dark app opens on
 * a dark board - so the set the literal is checked against is the union, while the light map is what the
 * "is this still the palette" floor counts.
 */
const blockOf = (css: string, header: RegExp): Map<string, string> => {
  const block = header.exec(css);
  const names = new Map<string, string>();
  if (block === null) return names;
  for (const m of (block[1] ?? '').matchAll(/(--[a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\s*;/g)) {
    names.set(m[1], m[2].toLowerCase());
  }
  return names;
};

const paletteValues = (): { names: Map<string, string>; values: Set<string> } => {
  const css = read(STYLES);
  const names = blockOf(css, /:root\s*\{([\s\S]*?)\}/);
  const dark = blockOf(css, /\[data-theme='dark'\]\s*\{([\s\S]*?)\}/);
  return { names, values: new Set([...names.values(), ...dark.values()]) };
};

test('the window surface is found in src/main, not assumed', () => {
  const surfaces = windowSurfaces(mainSources());
  const windows = mainSources().reduce(
    (sum, source) => sum + [...source.text.matchAll(/new (?:[A-Za-z_$][\w$]*\.)?BrowserWindow\s*\(/g)].length,
    0,
  );

  assert.ok(surfaces.length >= 1, 'found no backgroundColor in src/main - the scan is broken, not the app');
  assert.ok(windows >= 1, 'found no `new BrowserWindow(` in src/main - the scan is broken, not the app');
  assert.ok(
    surfaces.length >= windows,
    `${windows} window(s) but only ${surfaces.length} backgroundColor - a window would open on whatever the platform picks`,
  );
});

test('every window background is one of the palette values', () => {
  const { names, values } = paletteValues();
  // 40 declarations / 34 distinct values when this was written. Names are the surface that
  // matters, because two variables may legitimately hold the same colour.
  assert.ok(names.size >= 35, `${STYLES} declares only ${names.size} colour variables - is this still the palette?`);

  const problems = paletteProblems(values, windowSurfaces(mainSources()));
  assert.deepEqual(problems, [], `the window surface has left the palette:\n  ${problems.join('\n  ')}`);
});

test('the window background is the light board, not the old dark one', () => {
  const { values } = paletteValues();
  const surfaces = windowSurfaces(mainSources());
  const backboard = /--backboard\s*:\s*(#[0-9a-fA-F]{3,8})/.exec(read(STYLES));

  assert.ok(backboard !== null, `${STYLES} no longer declares --backboard`);
  const expected = backboard[1].toLowerCase();

  // The fault this replaces: a dark value that no longer belongs to any palette entry. Re-adding
  // it must fail even though "it is only one literal".
  assert.ok(!values.has('#080b12'), 'the old dark #080b12 is back in the palette - the window can flash dark again');

  for (const surface of surfaces) {
    assert.equal(
      surface.value,
      expected,
      `${surface.rel}: the first pixel the user sees is ${surface.value}, but the first page paints --backboard (${expected})`,
    );
  }
});

test('the palette matcher fails on the guilty samples and passes the innocent one', () => {
  const palette = new Set(['#f5f5f5', '#ffffff', '#1a1a1a']);

  assert.deepEqual(paletteProblems(palette, [{ rel: 'src/main/x.ts', value: '#080b12', literal: true }]), [
    'src/main/x.ts: backgroundColor #080b12 is not a value declared in src/renderer/src/styles.css',
  ]);

  // Non-literals are a problem of their own: nothing can be compared to the palette at all.
  assert.deepEqual(paletteProblems(palette, [{ rel: 'src/main/x.ts', value: 'theme.background', literal: false }]), [
    'src/main/x.ts: backgroundColor is theme.background, not a literal - the value cannot be checked against the palette',
  ]);

  assert.deepEqual(paletteProblems(palette, [{ rel: 'src/main/x.ts', value: '#f5f5f5', literal: true }]), []);
});
