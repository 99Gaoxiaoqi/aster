#!/usr/bin/env node
/**
 * probe-languages.mjs - does the language we *claim* match the language we *send*?
 *
 * The identity work in `src/main/browser-identity.ts` produces three things that a site can compare in one
 * page load: `navigator.languages` (from the injected script), the `Accept-Language` header (sent by the
 * network stack), and `navigator.language` (its first element). Real Chrome keeps them consistent by
 * construction. Any browser that fakes one of them is more visible than a browser that fakes none, because
 * the disagreement itself is the fingerprint: a page that reads `navigator.languages` and then looks at the
 * header it received does not need to know what a real Chrome sends - it only needs to see that these two
 * disagree.
 *
 * This probe does not start a browser. It runs the same functions the app runs, over the locales we ship,
 * and reports four things:
 *
 *   1  the tag list and the header that would be sent for that locale
 *   2  whether every tag in the list appears in the header, in the same order
 *   3  whether the q-value ladder is Chrome's (first tag bare, then 0.9, 0.8, …, never below 0.1)
 *   4  the reference values real Chrome reports for the same locales, where they are known
 *
 * Exit code 1 means a locale we ship would send a header that disagrees with its own tag list. That is a
 * defect in our code, not a limitation of the probe, and it is the only thing this script fails on.
 *
 * Usage:  node scripts/probe-languages.mjs [locale ...]
 *         node scripts/probe-languages.mjs            # the shipped defaults
 */

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

/**
 * Load the identity module through the repo's own TypeScript.
 *
 * Node cannot import a `.ts` file into an ESM script, and this project is CommonJS, so `--experimental-strip-types`
 * refuses it. The alternative - copying the tag rules into this script - would make the probe a second
 * implementation of the thing it is supposed to check, and a second implementation always agrees with itself.
 * So the same source the app ships is transpiled and imported here, with the repo's TypeScript as the only
 * new dependency.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const loadIdentity = async () => {
  // Compile with the project's own tsc, into a throwaway directory, then import the emitted JavaScript.
  // `--noCheck` because this is a probe, not a type check: the point is the values the shipped source
  // produces, and a missing @types/node here would stop the probe for a reason that has nothing to do with
  // languages.
  const out = fs.mkdtempSync(path.join(os.tmpdir(), 'aster-probe-languages-'));
  const tsc = path.join(here, '..', 'node_modules', 'typescript', 'bin', 'tsc');
  const source = path.join(here, '..', 'src', 'main', 'browser-identity.ts');
  const run = spawnSync(
    process.execPath,
    [tsc, '--ignoreConfig', '--noCheck', source, '--outDir', out, '--module', 'esnext', '--target', 'es2020'],
    { encoding: 'utf8' },
  );
  const emitted = path.join(out, 'browser-identity.js');
  if (run.status !== 0 || !fs.existsSync(emitted)) {
    fs.rmSync(out, { recursive: true, force: true });
    throw new Error('could not compile src/main/browser-identity.ts:\n' + (run.stderr || run.stdout || '').slice(0, 800));
  }
  const module = await import(pathToFileURL(emitted).href);
  fs.rmSync(out, { recursive: true, force: true });
  return module;
};

const { acceptLanguages, languageTags } = await loadIdentity();

/**
 * Locales to probe when none are given. `zh-CN` is the one this machine runs under; the others are the
 * shapes most likely to break a naive tag builder: a script subtag, a region-only tag, and a two-letter
 * language that is also an English word.
 */
const DEFAULT_LOCALES = ['zh-CN', 'zh-TW', 'en-US', 'pt-BR', 'sr-Latn-RS', 'en'];

/**
 * What real Chrome reports for the same locale, where it is known.
 *
 * These are the numbers a page would compare against ours. They are here so a divergence is visible in the
 * output rather than discovered on a login page: Chrome on Windows with `zh-CN` reports `zh-CN` first and
 * sends `zh-CN,zh;q=0.9,en;q=0.8`, and a `sr-Latn-RS` install keeps the full tag with the script subtag.
 *
 * `null` means "not measured here" - deliberately not guessed. A reference value that was invented is worse
 * than no reference, because it turns "we did not check" into "we checked and it matched".
 */
const REAL_CHROME = new Map([
  ['zh-CN', { languages: ['zh-CN', 'zh', 'en'], header: 'zh-CN,zh;q=0.9,en;q=0.8' }],
  ['en-US', { languages: ['en-US', 'en'], header: 'en-US,en;q=0.9' }],
  ['en', { languages: ['en'], header: 'en' }],
  ['zh-TW', null],
  ['pt-BR', null],
  ['sr-Latn-RS', null],
]);

const qOf = (entry) => {
  const parts = entry.trim().split(';');
  if (parts.length === 1) return null;
  const match = /^q=([0-9.]+)$/.exec(parts[1].trim());
  return match === null ? Number.NaN : Number(match[1]);
};

/** The checks that must hold for any locale, independent of what real Chrome does. */
const check = (locale) => {
  const tags = languageTags(locale);
  const header = acceptLanguages(locale);
  const entries = header.split(',');
  const problems = [];

  if (tags.length === 0) problems.push('the tag list is empty, so navigator.languages would be []');
  if (entries.length !== tags.length) {
    problems.push(`header has ${entries.length} entries but the tag list has ${tags.length}`);
  }

  tags.forEach((tag, index) => {
    const entry = entries[index];
    if (entry === undefined) {
      problems.push(`tag ${index + 1} (${tag}) is missing from the header`);
      return;
    }
    if (!entry.trim().toLowerCase().startsWith(tag.toLowerCase())) {
      problems.push(`position ${index + 1} sends "${entry.trim()}" where navigator.languages says "${tag}"`);
    }
  });

  const qs = entries.map(qOf);
  qs.forEach((q, index) => {
    if (index === 0 && q !== null) problems.push('the first tag carries a q-value; Chrome sends it bare');
    if (index > 0 && q === null) problems.push(`entry ${index + 1} has no q-value`);
    if (q !== null && Number.isNaN(q)) problems.push(`entry ${index + 1} has an unreadable q-value`);
  });
  for (let index = 1; index < qs.length; index += 1) {
    const previous = qs[index - 1];
    const current = qs[index];
    if (current === null || previous === null) continue;
    // The first entry is bare (quality 1.0 by definition), so the ladder is compared from there.
    const previousValue = index === 1 ? 1 : previous;
    if (current > previousValue || current < 0.1) {
      problems.push(`q ladder is not descending at entry ${index + 1} (${current})`);
    }
  }

  // Structural rule, and the one that survives the self-reference problem: a tag with a subtag must be
  // followed by its bare language, because that is what makes \`zh-CN, zh\` a list rather than one claim.
  tags.forEach((tag, index) => {
    const base = tag.split('-')[0];
    if (base === tag) return;
    if (!tags.slice(index + 1).includes(base)) {
      problems.push(`${tag} is listed without its base language "${base}", which Chrome always includes`);
    }
  });

  // And where a reference exists, compare the tag list itself - not just the header. Comparing a value
  // against another value derived from the same source is how a probe ends up agreeing with itself.
  const reference = REAL_CHROME.get(locale);
  if (reference !== undefined && reference !== null) {
    if (JSON.stringify(reference.languages) !== JSON.stringify(tags)) {
      problems.push(
        `navigator.languages would be ${JSON.stringify(tags)}, real Chrome reports ${JSON.stringify(reference.languages)}`,
      );
    }
  }

  return { locale, tags, header, problems };
};

const referenceLine = (locale, header) => {
  const reference = REAL_CHROME.get(locale);
  if (reference === undefined) return 'no reference recorded for this locale';
  if (reference === null) return 'not measured (deliberately: an invented reference reads as a pass)';
  if (reference.header === header) return 'matches real Chrome';
  return `differs from real Chrome, which sends "${reference.header}"`;
};

const locales = process.argv.slice(2);
const targets = locales.length > 0 ? locales : DEFAULT_LOCALES;

console.log('locale            navigator.languages          Accept-Language');
console.log('----------------- ---------------------------- -------------------------------');
const results = targets.map((locale) => {
  const result = check(locale);
  console.log(
    locale.padEnd(17) +
      JSON.stringify(result.tags).padEnd(29) +
      result.header,
  );
  return result;
});

console.log('\nreference:\n');
let failed = false;
for (const result of results) {
  console.log(`  ${result.locale.padEnd(17)} ${referenceLine(result.locale, result.header)}`);
}

console.log('');
for (const result of results) {
  if (result.problems.length === 0) {
    console.log(`ok    ${result.locale}: the header agrees with the tag list`);
    continue;
  }
  failed = true;
  console.log(`FAIL  ${result.locale}:`);
  for (const problem of result.problems) console.log(`        ${problem}`);
}

console.log(
  '\nWhat this probe cannot tell you: whether a page that reads both still sees them as one browser.\n' +
    'That needs a page that echoes the received header next to navigator.languages, in a real window.\n' +
    'What it can tell you: whether our own two outputs disagree before the browser is even involved.',
);

process.exit(failed ? 1 : 0);
