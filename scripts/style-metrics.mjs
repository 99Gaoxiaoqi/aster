#!/usr/bin/env node
/**
 * Counts the design smells that "looks AI generated" is made of, so that a before/after
 * comparison between two people is a comparison of the same thing.
 *
 * Why this file exists: three of us measured the same stylesheet tonight and got 104 vs 94
 * hex literals and 97 vs 111 custom-property uses. Nobody was wrong - each number was an
 * artifact of a different regex. A count is only meaningful next to the rule that produced
 * it, so the rules live here, once, and everyone quotes the output.
 *
 * Every rule below is deliberately narrow and documented. If a rule changes, the numbers
 * change, and that is a change to report rather than a detail to hide.
 *
 * Usage:
 *   node scripts/style-metrics.mjs                 # human readable
 *   node scripts/style-metrics.mjs --json          # for scripts
 *   node scripts/style-metrics.mjs --file <path>   # measure another file
 *
 * ## These numbers are descriptive, not targets
 *
 * A high count can mean drift, or it can mean two deliberately different rhythms in two
 * different places. On 2026-11-16 this file reported 20 spacing values; investigating them
 * showed `7px` used consistently inside permission-panel controls and `9px` used consistently
 * inside list rows. Collapsing those to "4/8/12/16" would have flattened two intentional
 * rhythms into one - and the person doing it would have felt justified, because "the metric
 * said so".
 *
 * So: use a count to ask a question, never as the answer. "Is this a system?" is decided by
 * looking at WHERE each value is used, which this script cannot see.
 *
 * Exit codes: 0 measured, 2 could not measure (missing file) - never a verdict.
 */
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const asJson = args.includes('--json');
const fileArgIndex = args.indexOf('--file');
const target = fileArgIndex === -1
  ? path.join(ROOT, 'src', 'renderer', 'src', 'styles.css')
  : path.resolve(args[fileArgIndex + 1] ?? '');

if (!existsSync(target)) {
  console.error(`cannot measure: ${target} does not exist`);
  process.exit(2);
}

const text = readFileSync(target, 'utf8');

/** Distinct values of a declaration, e.g. every distinct `border-radius` value. */
const distinct = (property) => {
  const values = new Set();
  for (const match of text.matchAll(new RegExp(`${property}\\s*:\\s*([^;}]+)`, 'g'))) {
    const value = match[1].trim().replace(/\s+/g, ' ');
    // Skip values that are only a variable reference: they are one *declared* value but
    // many possible rendered ones, and counting them as distinct inflates the number.
    if (value.startsWith('var(') && value.endsWith(')')) continue;
    values.add(value);
  }
  return [...values];
};

const count = (pattern) => (text.match(pattern) ?? []).length;

/**
 * Colour literals. Counts hex only - `oklch()`, `rgb()` and `hsl()` are deliberately out
 * of scope so that this number answers exactly one question: how many hard-coded hex
 * colours are there. A palette expressed in oklch would score 0 here and that is correct.
 */
const hexLiterals = (() => {
  const all = text.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [];
  const valid = all.filter((token) => [4, 5, 7, 9].includes(token.length));
  return { total: valid.length, distinct: new Set(valid.map((t) => t.toLowerCase())).size };
})();

/**
 * Spacing values, split by property. This is the dimension that stays unfixed longest
 * because moving boxes needs a visual check, which a headless run cannot provide - so the
 * only useful thing a tool can do here is make the debt countable.
 * Shorthands like `4px 8px` ARE split into their parts, on purpose: the question is which
 * lengths appear in the layout, not how a rule happened to be written. `0`, `auto` and bare
 * `var()` references are skipped - they are "no length" or "decided elsewhere", not a step.
 */
/**
 * Custom properties that hold a plain length, so a named token can be resolved back to the
 * value it actually renders as. Without this, giving a value a name would *raise* `kinds`:
 * the name is a new string while the old literal usually survives elsewhere in the file, so
 * the correct action (name the rhythm) would score as a regression.
 */
const lengthTokens = new Map();
for (const match of text.matchAll(/(--[a-z0-9-]+)\s*:\s*(-?[\d.]+(?:px|rem|em))\b/g)) {
  lengthTokens.set(match[1], match[2]);
}

const named = new Map();
const spacingValues = (property) => {
  // Counts matter as much as the set: "20 kinds" and "20 kinds, one of which is used 11
  // times" are different pictures of the same file. Frequencies also make an intentional
  // rhythm visible - a value used 11 times is a habit, a value used once may be a mistake.
  const counts = new Map();
  for (const match of text.matchAll(new RegExp(`(?<![-\\w])${property}(?:-(?:top|right|bottom|left|inline|block)(?:-(?:start|end))?)?\\s*:\\s*([^;}]+)`, 'g'))) {
    for (const part of match[1].split(/\s+/)) {
      const value = part.trim();
      if (!value || value === '0' || value === 'auto') continue;
      // Named lengths are counted separately, not dropped. Dropping them was wrong in a way
      // that mattered: when two rhythms were given names (`--panel-gap`, `--row-gap`) the
      // literal count fell from 6 to 4 and the report then read as "the two rhythms were
      // collapsed" - the opposite of what had happened. A named value is still a value.
      if (/^var\(\s*--[a-z0-9-]+\s*\)$/.test(value)) {
        named.set(value, (named.get(value) ?? 0) + 1);
        // Counted as the length it renders as, not as its name: `kinds` answers "which
        // lengths are in use", and renaming does not change that set.
        const inner = /var\(\s*(--[a-z0-9-]+)\s*\)/.exec(value)?.[1] ?? '';
        const rendered = lengthTokens.get(inner);
        if (rendered) counts.set(rendered, (counts.get(rendered) ?? 0) + 1);
        continue;
      }
      if (!/^-?[\d.]+(px|rem|em)$/.test(value)) continue;
      counts.set(value, (counts.get(value) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .sort((a, b) => parseFloat(a[0]) - parseFloat(b[0]) || a[0].localeCompare(b[0]))
    .map(([value, count]) => ({ value, count }));
};

const radii = distinct('border-radius');
const fontSizes = distinct('font-size');
const customPropertyUses = count(/var\(\s*--[a-z0-9-]+\s*\)/g);
const customPropertyDeclarations = new Set(
  [...text.matchAll(/(--[a-z0-9-]+)\s*:/g)].map((m) => m[1]),
).size;

const spacing = {
  padding: spacingValues('padding'),
  margin: spacingValues('margin'),
  gap: spacingValues('gap'),
};
const distinctValues = (entries) => new Set(entries.map((entry) => entry.value)).size;
const spacingKindsByProperty = {
  gap: distinctValues(spacing.gap),
  padding: distinctValues(spacing.padding),
  margin: distinctValues(spacing.margin),
};
const spacingKinds = new Set(
  [...spacing.padding, ...spacing.margin, ...spacing.gap].map((entry) => entry.value),
).size;

const metrics = {
  file: path.relative(ROOT, target).replaceAll(path.sep, '/'),
  bytes: Buffer.byteLength(text, 'utf8'),
  radiusKinds: radii.length,
  radiusValues: radii.sort(),
  fontSizeKinds: fontSizes.length,
  fontSizeValues: fontSizes.sort(),
  gradients: count(/gradient\(/g),
  backdropFilter: count(/backdrop-filter\s*:/g),
  boxShadow: count(/box-shadow\s*:/g),
  animations: count(/@keyframes/g),
  hexLiterals: hexLiterals.total,
  hexDistinct: hexLiterals.distinct,
  customPropertyUses,
  customPropertyNames: customPropertyDeclarations,
  spacingKinds,
  spacingKindsByProperty,
  spacingGap: spacing.gap,
  spacingPadding: spacing.padding,
  spacingMargin: spacing.margin,
};

/**
 * Render a value for the human-readable report, and never throw on a missing one.
 *
 * The first version of the per-property line interpolated `metrics.spacingKindsByProperty.gap`
 * directly. The field was never added to `metrics`, so the script printed two and a half
 * lines and then died with `Cannot read properties of undefined (reading 'gap')` - half a
 * table, which is worse than no table for anybody comparing before and after.
 *
 * A metric that cannot be computed must say so. Silence and a crash look the same to a
 * reader who only sees the lines that made it out.
 */
const show = (value) => {
  if (value === undefined || value === null) return '(not computed)';
  if (typeof value === 'number' && !Number.isFinite(value)) return '(not computed)';
  return String(value);
};

const selfCheck = computeSelfCheck();

if (asJson) {
  // stdout carries the object and nothing else; the verdict is a field of that object.
  // This order matters: the self-check used to run AFTER the branch below, so `--json` printed
  // a valid object and then a human sentence on the same stream. People see two normal lines;
  // every `JSON.parse` fails on the second one. The only purpose of `--json` is to be read by
  // a machine, so a `--json` that only people can read is not a `--json`.
  console.log(JSON.stringify({ ...metrics, selfCheck }, null, 2));
  if (!selfCheck.ok) {
    console.error(`style-metrics: self-check failed -> ${selfCheck.problems.join('; ')}`);
    process.exit(1);
  }
} else {
  console.log(`file ${metrics.file} (${metrics.bytes} B)`);
  console.log(`  radius kinds        ${metrics.radiusKinds}  ${metrics.radiusValues.join(' | ')}`);
  console.log(`  font-size kinds     ${metrics.fontSizeKinds}  ${metrics.fontSizeValues.join(' | ')}`);
  console.log(`  gradients           ${metrics.gradients}`);
  console.log(`  backdrop-filter     ${metrics.backdropFilter}`);
  console.log(`  box-shadow          ${metrics.boxShadow}`);
  console.log(`  @keyframes          ${metrics.animations}`);
  console.log(`  hex literals        ${metrics.hexLiterals} (${metrics.hexDistinct} distinct)`);
  console.log(`  var(--) uses        ${metrics.customPropertyUses} (${metrics.customPropertyNames} names declared)`);
  const fmt = (list) => list.map((entry) => `${entry.value}x${entry.count}`).join(' ') || '(none)';
  const resolveName = (value) => {
    const inner = /var\(\s*(--[a-z0-9-]+)\s*\)/.exec(value)?.[1] ?? '';
    return lengthTokens.get(inner) ?? '';
  };
  const namedLine =
    named.size === 0
      ? ''
      : `  + named (counted as the length each renders as): ${[...named.entries()]
          .map(([value, n]) => `${value}x${n}${resolveName(value) ? '=' + resolveName(value) : ''}`)
          .join(' ')}`;
  console.log(`  spacing kinds       ${show(metrics.spacingKinds)} (union)   per property: gap ${show(metrics.spacingKindsByProperty?.gap)}` +
    ` · padding ${show(metrics.spacingKindsByProperty?.padding)} · margin ${show(metrics.spacingKindsByProperty?.margin)}`);
  console.log(`                  gap:     ${fmt(metrics.spacingGap)}`);
  console.log(`                      padding: ${fmt(metrics.spacingPadding)}`);
  console.log(`                      margin:  ${fmt(metrics.spacingMargin)}${namedLine}`);
  console.log('  note: a named token is counted as the length it renders as, so renaming a');
  console.log('        value does not change kinds. Shorthands are split; 0 and auto skipped.');
  console.log('        hex only - oklch/rgb/hsl are out of scope by design.');
  if (selfCheck.ok) {
    console.log('  self-check          ok (every field computed, no negative or NaN counts, union >= each part)');
  } else {
    console.error('\nself-check FAILED - these numbers should not be used:');
    for (const problem of selfCheck.problems) console.error(`  ${problem}`);
    process.exit(1);
  }
}

/**
 * Self-check: the tool reports on the stylesheet, so it has to be able to report on itself.
 *
 * Computed before the output because the JSON branch embeds it: a verdict printed next to the
 * data can go out of sync with the data, one carried inside the same object cannot.
 *
 * Three things are asserted, all cheap and all of the kind that fails loudly instead of
 * quietly:
 *
 *   1. every metric in the table computed (a missing one prints "(not computed)" above, and
 *      the verdict makes the exit code non-zero so a careless `npm run` cannot look clean);
 *   2. no metric came out negative or as NaN - the shape a broken regex takes, since it
 *      matches nothing and then divides or subtracts;
 *   3. the per-property counts agree with the union: every property's distinct count must be
 *      at most the union's, and the union must be at least the largest of them. A union that
 *      silently only saw one property is exactly the failure of a few days ago.
 */
function computeSelfCheck() {
  const problems = [];
  for (const [key, value] of Object.entries(metrics)) {
    if (value === undefined || value === null) problems.push(`${key} is ${value}`);
    if (typeof value === 'number' && (!Number.isFinite(value) || value < 0)) problems.push(`${key} is ${value}`);
  }
  // Read the groups through `metrics`, not through the module constant: the printer reads them
  // from there, so checking the constant would validate something the report does not use. That
  // is how a "self-check ok" line can sit under a table full of holes.
  const groups = Object.entries(metrics.spacingKindsByProperty ?? {});
  if (groups.length !== 3) {
    problems.push(`spacingKindsByProperty should have 3 properties (gap, padding, margin), found ${groups.length}`);
  }
  for (const [name, kinds] of groups) {
    if (!Number.isFinite(kinds) || kinds < 0) problems.push(`spacingKindsByProperty.${name} is ${kinds}`);
    if (kinds > metrics.spacingKinds) {
      problems.push(`spacingKindsByProperty.${name} (${kinds}) exceeds the union (${metrics.spacingKinds})`);
    }
  }
  const largestProperty = Math.max(0, ...groups.map(([, kinds]) => kinds));
  if (metrics.spacingKinds < largestProperty) {
    problems.push(`the union (${metrics.spacingKinds}) is smaller than one of its parts (${largestProperty})`);
  }
  return { ok: problems.length === 0, problems };
}
