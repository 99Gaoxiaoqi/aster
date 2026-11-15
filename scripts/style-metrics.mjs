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
const spacingValues = (property) => {
  // Counts matter as much as the set: "20 kinds" and "20 kinds, one of which is used 11
  // times" are different pictures of the same file. Frequencies also make an intentional
  // rhythm visible - a value used 11 times is a habit, a value used once may be a mistake.
  const counts = new Map();
  for (const match of text.matchAll(new RegExp(`(?<![-\\w])${property}\\s*:\\s*([^;}]+)`, 'g'))) {
    for (const part of match[1].split(/\s+/)) {
      const value = part.trim();
      if (!value || value === '0' || value === 'auto' || value.startsWith('var(')) continue;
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
  spacingGap: spacing.gap,
  spacingPadding: spacing.padding,
};

if (asJson) {
  console.log(JSON.stringify(metrics, null, 2));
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
  console.log(`  spacing kinds       ${metrics.spacingKinds}  gap: ${fmt(metrics.spacingGap)}`);
  console.log(`                      padding: ${fmt(metrics.spacingPadding)}`);
  console.log('  note: hex only, oklch/rgb/hsl are out of scope by design');
}