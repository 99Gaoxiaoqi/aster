/**
 * @kind detection
 *
 * The generated pages scale with the appearance setting, and there is exactly one place that decides
 * how the scale reaches them.
 *
 * #46 S2b turned `font-size: Npx` into `calc(Npx * var(--font-scale))` on six surfaces. That is only
 * half the change: the value still has to arrive. `PAGE_TOKENS` carries `--font-scale: 1;`, and
 * `pageTokens(scale)` replaces that one declaration. The failure modes this file exists for are all
 * quiet ones:
 *
 *   a page keeps using the constant directly      -> it renders at 1x while its neighbours scale
 *   the anchor stops matching the constant        -> `String.replace` returns the table unchanged
 *   a second `--font-scale:` appears in the dark  -> replace rewrites only the first; dark stays 1x
 *
 * None of those is visible from a page-level test: the page renders, the CSS parses, the font sizes are
 * valid. So the checks are on the shape of the source (`index.ts`) and on the substituter's output.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test'

import { codeOnly } from './support/source-window.js';

import { FONT_SCALE_ANCHOR, applyFontScale, scaleAnchorProblems } from '../src/main/page-tokens.js';

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
// #116: the table moved out of the composition root into the pages' own directory.
const MAIN = 'src/main/protocol/page-tokens.ts';

const read = (rel: string): string => {
  assert.ok(REPO_ROOT, 'ASTER_REPO_ROOT is not set - run the suite through `npm test`');
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
};

/** The composition root plus every `aster://` page file (#102). */
const pageCorpus = (): string => {
  // The scale reader moved to its own module in #151 cut 1; the assertion below still wants the file
  // that *declares* it, so both are read and the corpus stays name-based rather than line-based.
  const parts = [read(MAIN), read('src/main/index.ts'), read('src/main/internal-pages.ts'), read('src/main/page-services.ts')];
  const dir = path.join(REPO_ROOT, 'src', 'main', 'protocol', 'pages');
  for (const name of fs.readdirSync(dir)) {
    if (name.endsWith('.ts')) parts.push(fs.readFileSync(path.join(dir, name), 'utf8'));
  }
  return parts.join(String.fromCharCode(10));
};

/** The constant's body, matched by name: a decoy `:root` template cannot be picked by position. */
const constantOf = (source: string): string => {
  const match = /const PAGE_TOKENS = `([\s\S]*?)`/.exec(source);
  assert.ok(match, `${MAIN} no longer declares \`const PAGE_TOKENS = \`...\`; this check is stale`);
  return match[1] ?? '';
};

/** Comments still talk about these names; only executable text is judged. */
const withoutComments = (text: string): string =>
  codeOnly(text);

const walkSources = (dir: string): string[] => {
  const absolute = path.join(REPO_ROOT, dir);
  return fs.readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) return walkSources(rel);
    return /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [rel] : [];
  });
};

test('the real token table has one scale declaration, in the light :root', () => {
  const tokens = constantOf(codeOnly(read(MAIN)));

  assert.deepEqual(scaleAnchorProblems(tokens), []);
  assert.equal((tokens.match(/--font-scale:/g) ?? []).length, 1, 'exactly one --font-scale declaration');
  assert.equal((tokens.match(/--font-scale:\s*1;/g) ?? []).length, 1, `exactly one "${FONT_SCALE_ANCHOR}"`);

  const darkAt = tokens.indexOf('@media (prefers-color-scheme: dark)');
  assert.ok(darkAt > 0, 'PAGE_TOKENS must still carry a dark block');
  assert.ok(tokens.indexOf('--font-scale:') < darkAt, 'the scale is declared in the light block only');
});

test('the substituter replaces the scale and leaves one declaration behind', () => {
  const tokens = constantOf(codeOnly(read(MAIN)));

  for (const scale of [0.8, 1.2]) {
    const out = applyFontScale(tokens, scale);
    assert.equal((out.match(/--font-scale:/g) ?? []).length, 1, `scale ${scale}: exactly one declaration`);
    assert.ok(out.includes(`--font-scale: ${scale};`), `scale ${scale}: the value is not in the output`);
    assert.equal(out.includes('--font-scale: 1;'), false, `scale ${scale}: the 1x declaration survived`);
    // Everything else is untouched: a replace that moved the palette would be a different change.
    assert.equal(out.replace(`--font-scale: ${scale};`, FONT_SCALE_ANCHOR), tokens);
  }

  // 1 is a legitimate input, not a broken one - the assertion above must not be copied to it.
  const one = applyFontScale(tokens, 1);
  assert.equal((one.match(/--font-scale: 1;/g) ?? []).length, 1, 'scale 1 must still say 1x');
});

test('a second scale declaration, or a stale anchor, is refused instead of silently ignored', () => {
  const tokens = constantOf(codeOnly(read(MAIN)));

  // The dark-block copy: `String.replace` would rewrite the light one and leave this at 1x.
  const darkAt = tokens.indexOf('@media (prefers-color-scheme: dark)');
  const duplicated = tokens.slice(0, darkAt) + '--font-scale: 1;\n' + tokens.slice(darkAt);
  assert.notDeepEqual(scaleAnchorProblems(duplicated), [], 'two declarations must be reported');
  assert.throws(() => applyFontScale(duplicated, 1.2), /exactly 1 --font-scale declaration/);

  // The anchor drifted: the replace would return the table unchanged, at 1x, with no error.
  const drifted = tokens.replace('--font-scale: 1;', '--font-scale: 1.0;');
  assert.notDeepEqual(scaleAnchorProblems(drifted), [], 'a drifted anchor must be reported');
  assert.throws(() => applyFontScale(drifted, 1.2), /anchor/);

  // A table with no dark block at all is legitimate: it must pass, not be judged "after a dark block that
  // is not there". Noel found the `darkAt = -1` version of that bug on the real module.
  const lightOnly = tokens.slice(0, darkAt);
  assert.ok(lightOnly.includes('--font-scale: 1;'), 'the light-only fixture lost the scale');
  assert.deepEqual(scaleAnchorProblems(lightOnly), [], 'a light-only table must not be refused');
  assert.equal(applyFontScale(lightOnly, 1.2).includes('--font-scale: 1.2;'), true);

  // The dark-only shape: a value that exists only where dark mode applies. The line ending is `\r?\n`
  // because the working tree is CRLF, and a silent no-op here would make the check pass by doing nothing.
  const inDarkOnly = tokens
    .replace(/--font-scale: 1;\r?\n/, '')
    .replace(/(@media \(prefers-color-scheme: dark\) \{\r?\n\s*:root \{)/, '$1\n      --font-scale: 1;');
  assert.notEqual(inDarkOnly, tokens, 'the fixture did not change the table');
  assert.match(scaleAnchorProblems(inDarkOnly).join(' | '), /outside the light :root block/);

  // Inside no block at all, but still before the dark one: "before dark" accepted this shape, "inside the
  // light :root" must not - moving the declaration past the closing brace is the silent way to lose light.
  const lightClose = tokens.indexOf('}', tokens.search(/:root\s*\{/));
  const betweenBlocks =
    tokens.replace(/--font-scale: 1;\r?\n/, '').slice(0, lightClose) +
    '\n  --font-scale: 1;' +
    tokens.slice(lightClose);
  assert.match(scaleAnchorProblems(betweenBlocks).join(' | '), /outside the light :root block/);
});

test('only the substituter reads the constant: no page interpolates it directly', () => {
  const problems: string[] = [];

  for (const rel of walkSources('src')) {
    const text = withoutComments(read(rel));
    if (text.includes('${PAGE_TOKENS}')) problems.push(`${rel}: interpolates \${PAGE_TOKENS}, so that page stays at 1x`);
    if (/PAGE_TOKENS\s*\+/.test(text)) problems.push(`${rel}: concatenates PAGE_TOKENS, so that page stays at 1x`);
    if (rel !== MAIN && text.includes('PAGE_TOKENS')) {
      problems.push(`${rel}: names PAGE_TOKENS outside ${MAIN} - the table has one home`);
    }
  }

  // index.ts may hold the declaration and the two allowed calls, nothing else. Counting is the wrong
  // shape here: the declaration itself is not a use, so what is checked is each line's form.
  for (const [index, raw] of read(MAIN).split('\n').entries()) {
    // Stripped per line, not as a whole file: the line number is part of the report, and `codeOnly` over the
    // whole file drops comment lines and would shift every index after them.
    const line = codeOnly(raw);
    if (!line.includes('PAGE_TOKENS')) continue;
    const allowed =
      /const PAGE_TOKENS = `/.test(line) ||
      /assertFontScaleAnchor\(PAGE_TOKENS\)/.test(line) ||
      /applyFontScale\(PAGE_TOKENS, scale\)/.test(line);
    if (!allowed) problems.push(`${MAIN}:${index + 1}: ${line.trim()}`);
  }

  assert.deepEqual(problems, [], 'the shared table is read somewhere other than the substituter:\n  ' + problems.join('\n  '));

  // The guard has to run at import, not on the first render: inside `applyFontScale` alone, a broken
  // anchor surfaces as "this page will not open" inside a protocol handler. `^...$` in multiline mode
  // means the line is not indented anywhere - i.e. it sits at module level.
  assert.match(
    read(MAIN),
    /^assertFontScaleAnchor\(PAGE_TOKENS\)$/m,
    `${MAIN} no longer asserts the anchor at module load, so a broken table would fail at first render`,
  );
});

test('the scale is substituted per render, not captured once', () => {
  const source = pageCorpus();
  // A value read at module load would freeze the page at whatever the setting was on startup.
  // #151 cut 1: the reader now calls the injected thunk (`settings()`), which is still a per-call read -
  // the failure mode this pins is a captured value, and both spellings are thunks.
  assert.match(source, /const pageFontScale = \(\): number => settings\(\)\?\.getAppearance\(\)\.fontScale \?\? 1/);
  assert.match(source, /const pageTokens = \(scale: number\): string => applyFontScale\(PAGE_TOKENS, scale\)/);

  // Every generated page's style goes through it. Counting call sites is the point: adding a page that
  // spells `PAGE_TOKENS` itself is the failure above, and dropping one of these replacements is a page
  // that silently stops scaling.
  // Every generated page's style goes through it. Two spellings count now that pages take the token
  // helper through their deps object (#102): `pageTokens(...)` in the root and `deps.pageTokens(...)`
  // in a page file.
  const sites = (source.match(/(?:deps\.)?pageTokens\((?:deps\.)?pageFontScale\(\)\)/g) ?? []).length;
  assert.equal(sites, 10, `expected 10 pageTokens(pageFontScale()) call sites, found ${sites}`);
});

test('the new-tab page receives the scale through its blob, before it renders', () => {
  // The new-tab document has no preload and no main-process style string: it imports the shell's
  // stylesheet, whose fallback is 1. So the scale travels in the blob it already fetches. Without this,
  // it is the one surface that never scales (Noel measured it on `1c89098`).
  const blobSource = read('src/main/newtab-blob.ts');
  assert.match(blobSource, /fontScale: deps.pageFontScale()/, 'newtabBlob does not carry the scale');
  // #116: MAIN is the token table now; the blob's wiring still lives in the composition root.
  const root = read('src/main/index.ts');
  assert.match(root, /newtabBlob: \(\) => newtabBlob\(newtabBlobDeps\)/, 'the root no longer hands the blob its inputs');
  assert.match(root, /const newtabBlobDeps = {[\s\S]{0,200}pageFontScale/, 'the deps object does not carry the scale lookup');

  const page = read('src/renderer/src/newtab.tsx');
  assert.match(page, /readInjectedFontScale\(injected\)/, 'the page does not read the scale from the blob');
  const setAt = page.indexOf("setProperty('--font-scale'");
  assert.ok(setAt !== -1, 'the page never sets --font-scale, so it renders at the stylesheet fallback');
  const renderAt = page.indexOf('createRoot(root).render(');
  assert.ok(renderAt > setAt, 'the scale is set after the first render, so the first paint is at 1x');
});

test('the empty state scales, and each surface keeps the size it already had', () => {
  // The empty state had no font-size and inherited the body's 16px, so at 120% it stayed 16px while the
  // page around it grew. Test measured all six at 1x before this line existed: five read 16px, bookmarks
  // reads 14px because it declares its own. Declaring 16 on the five is therefore an equivalent rewrite,
  // and "unifying" bookmarks to 16 would be picking a new size - the distinction this test pins.
  const inherited = [
    'src/main/translate-page.ts',
    'src/main/recall-page.ts',
    'src/main/activity-page.ts',
    'src/main/downloads-page.ts',
    'src/main/protocol/pages/history.ts',
  ];
  for (const rel of inherited) {
    assert.match(
      read(rel),
      /^[ \t]*\.empty \{[^\n]*font-size: calc\(16px \* var\(--font-scale\)\)/m,
      `${rel}: the empty state does not scale, so it stays 16px at 120%`,
    );
  }

  const bookmarks = read('src/main/bookmarks-page.ts');
  assert.match(
    bookmarks,
    /^[ \t]*\.empty \{[^\n]*font-size: calc\(14px \* var\(--font-scale\)\)/m,
    'bookmarks declares 14px for its empty state; that must stay 14, not be unified with the others',
  );
  assert.equal(bookmarks.includes('calc(16px * var(--font-scale))'), false, 'bookmarks empty state was resized');
});
