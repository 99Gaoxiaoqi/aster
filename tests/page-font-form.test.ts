/**
 * @kind detection
 *
 * Every page font size is either a registered step or a registered base under the multiplier.
 *
 * The two tables in `scripts/check-tokens.mjs` answer different questions, and neither can see a
 * declaration form it does not parse. That gap is why this file exists rather than only the tables:
 * `check-tokens` walks the stylesheet and the inline `<style>` blocks it knows about, so a page module
 * it does not scan (activity, reader, translate, …) can hold `calc(11px * …)` and the step table never
 * runs. Reading `src/main` as text covers all of them with one scan.
 *
 * What is checked, per `font-size:` declaration:
 *
 *   Npx                                  -> must be in PAGE_FONT_STEPS, or be a recorded exemption
 *   calc(Npx * var(--font-scale))        -> the base must be in PAGE_SCALE_BASES
 *   anything else                        -> reported as an unregistered form
 *
 * plus `font:` shorthands, because those set a size too: the only accepted value is a keyword that sets
 * none (`inherit` and friends). A numeric shorthand is allowed solely on the files named as excluded
 * surfaces. Without this half, a page could write `font: 13px system-ui` and both tables would be blind
 * to it - the same shape as the bug that made this file exist.
 *
 * and the totals, because a number that is not asserted is a number nobody notices changing.
 *
 * What this cannot see: whether the rule applies to the element it names, whether a size is right for
 * its surface, or a size arriving through something that is not a `font-size` declaration (a shorthand,
 * a transform, an inline style built in code). It is the inventory, not the judgement.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { pathToFileURL } from 'node:url';

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';

type Checker = {
  PAGE_FONT_STEPS: string[];
  PAGE_SCALE_BASES: string[];
};

let cached: Checker | null = null;
const checker = async (): Promise<Checker> => {
  if (!cached) {
    const url = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'check-tokens.mjs')).href;
    cached = (await import(url)) as Checker;
  }
  return cached;
};

const walkSources = (dir: string): string[] => {
  const absolute = path.join(REPO_ROOT, dir);
  return fs.readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) return walkSources(rel);
    return /\.(ts|tsx)$/.test(entry.name) && !entry.name.endsWith('.d.ts') ? [rel] : [];
  });
};

/**
 * Declarations that are allowed to name a size directly.
 *
 * One entry, and it is the selection card: an overlay is a transient surface anchored to a point on the
 * page, so it does not take part in the reading scale (#46's product decision). Recorded with its reason
 * rather than by filename pattern, so a second one has to be written down here.
 */
const EXEMPT = new Set([
  'src/main/selection-card-page.ts:18px',
]);

/** Today's shape. A drift in any number is the signal that a form arrived unseen. */
const TOTALS = { declarations: 79, scaled: 78, bare: 1, shorthand: 9, shorthandSized: 6 };

/**
 * Files where a numeric `font:` shorthand is legitimate.
 *
 * These are the surfaces #46 excludes from scaling: overlays anchored to a point on a page, and scripts
 * injected into documents Aster does not own. They set a size on purpose and must not scale, so they are
 * named one by one rather than matched by a pattern - a seventh one should be a decision, not a slip.
 */
const OVERLAY_OR_INJECTED = new Set([
  'src/main/agent-overlay-view.ts',
  'src/main/link-status-view.ts',
  'src/main/page-translate-script.ts',
  'src/main/quick-look-controls.ts',
  'src/main/selection-card-page.ts',
  'src/main/selection-bar-script.ts',
]);

/** `font: inherit` and friends - a shorthand that deliberately sets no size. */
const FONT_SHORTHAND_KEYWORDS = new Set(['inherit', 'unset', 'initial', 'revert', 'revert-layer']);

type Decl = { file: string; line: number; value: string };

const declarations = (property: 'font-size' | 'font'): Decl[] => {
  const out: Decl[] = [];
  // `font:` must not match `font-family`/`font-weight`: the guard is the character before the name and the
  // colon immediately after it.
  const pattern = property === 'font-size' ? /font-size:\s*([^;}\n]+)/g : /(^|[\s{;])font:\s*([^;}\n]+)/g;
  for (const rel of walkSources('src/main')) {
    const text = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    for (const match of text.matchAll(pattern)) {
      const line = text.slice(0, match.index ?? 0).split('\n').length;
      const value = property === 'font-size' ? match[1] : match[2];
      out.push({ file: rel, line, value: (value ?? '').trim() });
    }
  }
  return out;
};

const STEP = /^(\d+)px$/;
const SCALED = /^calc\(\s*(\d+)px\s*\*\s*var\(--font-scale\)\s*\)$/;

test('every font-size in src/main is a registered step, a registered base, or a recorded exemption', async () => {
  const api = await checker();
  assert.ok(REPO_ROOT, 'ASTER_REPO_ROOT is not set - run the suite through `npm test`');

  const problems: string[] = [];
  let scaled = 0;
  let bare = 0;

  for (const decl of declarations('font-size')) {
    const at = `${decl.file}:${decl.line}`;
    const scaledMatch = SCALED.exec(decl.value);
    if (scaledMatch !== null) {
      scaled += 1;
      const base = `${scaledMatch[1]}px`;
      if (!api.PAGE_SCALE_BASES.includes(base)) {
        problems.push(`${at}: calc base ${base} is not in PAGE_SCALE_BASES - if this is deliberate, add it there`);
      }
      continue;
    }

    const stepMatch = STEP.exec(decl.value);
    if (stepMatch !== null) {
      bare += 1;
      const size = `${stepMatch[1]}px`;
      const exempt = [...EXEMPT].some((entry) => entry === `${decl.file}:${size}`);
      if (!api.PAGE_FONT_STEPS.includes(size) && !exempt) {
        problems.push(`${at}: bare font-size ${size} is not a registered page step (PAGE_FONT_STEPS)`);
      }
      continue;
    }

    // Anything else - clamp(), em, rem, %, var(--x), a shorthand - is a form neither table parses.
    problems.push(`${at}: unregistered font-size form "${decl.value}" - only Npx and calc(Npx * var(--font-scale)) are covered`);
  }

  assert.deepEqual(problems, [], 'font-size declarations outside the two tables:\n  ' + problems.join('\n  '));
  assert.equal(scaled + bare, TOTALS.declarations, 'the number of font-size declarations changed; update the totals with the reason');
  assert.equal(scaled, TOTALS.scaled, 'the number of scaled declarations changed');
  assert.equal(bare, TOTALS.bare, 'the number of bare declarations changed');
});

test('a naked 16px is not a step, and the empty state is allowed to scale from it', async () => {
  const api = await checker();

  // 16 is in the base table because the empty state had to state the size it already inherited. It is
  // deliberately absent from the step table: allowed as a multiplier's base, not as a fifth size.
  assert.equal(api.PAGE_SCALE_BASES.includes('16px'), true, '16 must be a registered base');
  assert.equal(api.PAGE_FONT_STEPS.includes('16px'), false, '16 must not be a page step');

  // 11 and 15 are real bases that were never steps - the case that made one table impossible.
  assert.equal(api.PAGE_SCALE_BASES.includes('11px'), true, 'activity .badge scales 11px');
  assert.equal(api.PAGE_SCALE_BASES.includes('15px'), true, 'reader body / translate source scale 15px');
  assert.equal(api.PAGE_FONT_STEPS.includes('11px'), false);
});

test('a font: shorthand may not set a size outside the excluded surfaces', async () => {
  await checker();
  const problems: string[] = [];
  let keyword = 0;
  let sized = 0;

  for (const decl of declarations('font')) {
    const at = `${decl.file}:${decl.line}`;
    if (FONT_SHORTHAND_KEYWORDS.has(decl.value.toLowerCase())) {
      keyword += 1;
      continue;
    }
    sized += 1;
    if (!OVERLAY_OR_INJECTED.has(decl.file)) {
      problems.push(`${at}: font: ${decl.value} sets a size - use font-size so the scale can see it`);
    }
  }

  assert.deepEqual(problems, [], 'font: shorthands that set a size:\n  ' + problems.join('\n  '));
  assert.equal(keyword + sized, TOTALS.shorthand, 'the number of font: declarations changed');
  assert.equal(sized, TOTALS.shorthandSized, 'the number of sized font: declarations changed');
  assert.equal(TOTALS.declarations + TOTALS.shorthand, 88, 'the two scans together cover 88 declarations');
});
