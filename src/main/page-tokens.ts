/**
 * The font-scale arithmetic the generated pages share.
 *
 * The pages are separate documents: they cannot see the renderer's `--font-scale`, so `PAGE_TOKENS`
 * carries a local one and every page font-size is `calc(Npx * var(--font-scale))`. This module owns the
 * one place that value is substituted, so the substituter and the checks on it can be tested without
 * pulling in the main process.
 *
 * Why a string replace rather than a function that generates the whole block: the token table is read
 * by name from `index.ts` by five gates (`check-tokens`, `inline-theme-parity`, `design-tokens`,
 * `motion`, `bookmarks-route-contract`). Moving it into a function would migrate all of those reads
 * for a change that only needs one declaration to differ.
 *
 * The failure this guards against is quiet: `String.replace` rewrites the first match only, so a second
 * `--font-scale:` declaration - a copy added inside the dark block, say - would leave dark mode at 1x
 * while light mode scaled, with every page still rendering and nothing red.
 */

export const FONT_SCALE_ANCHOR = '--font-scale: 1;';

const occurrences = (haystack: string, needle: string): number => haystack.split(needle).length - 1;

/**
 * Everything that must be true of the token table before its scale can be replaced.
 *
 * Returns sentences rather than throwing so the startup guard and the test can report the same reading.
 */
export const scaleAnchorProblems = (tokens: string): string[] => {
  const problems: string[] = [];
  const declarations = occurrences(tokens, '--font-scale:');
  const anchors = occurrences(tokens, FONT_SCALE_ANCHOR);
  const scaleAt = tokens.indexOf('--font-scale:');

  if (declarations !== 1) {
    problems.push(`expected exactly 1 --font-scale declaration, found ${declarations}`);
  }
  if (anchors !== 1) {
    problems.push(`expected exactly 1 "${FONT_SCALE_ANCHOR}" anchor, found ${anchors}`);
  }

  // The declaration must sit *inside* the light `:root`, not merely before the dark block. Checking only
  // "before dark" accepts a scale placed after the light block closes - which is exactly the shape that
  // makes light mode resolve nothing. `lightEnd` takes the first `}` after `:root {`, so this assumes the
  // light block is flat (no nested rule); if it ever gains one, this has to become a paired scan.
  const lightStart = /:root\s*\{/.exec(tokens)?.index ?? -1;
  const lightEnd = lightStart === -1 ? -1 : tokens.indexOf('}', lightStart);
  if (lightStart === -1 || lightEnd === -1) {
    problems.push('no light :root block found, so there is nowhere for --font-scale to live');
  } else if (scaleAt >= 0 && !(lightStart < scaleAt && scaleAt < lightEnd)) {
    problems.push('--font-scale is declared outside the light :root block, so light mode would have no value');
  }
  return problems;
};

/**
 * Fail at import time when the anchor is not what the replace assumes.
 *
 * Called at the top level of `index.ts`, next to the constant: a broken anchor should stop the main
 * process from starting, not surface as "this page will not open" inside a protocol handler.
 */
export const assertFontScaleAnchor = (tokens: string): void => {
  const problems = scaleAnchorProblems(tokens);
  if (problems.length > 0) throw new Error(`the generated-page token table cannot be scaled: ${problems.join('; ')}`);
};

/**
 * The token table with its font scale replaced.
 *
 * The scale comes from `Number(slider) / 100`, so it is always k/100 for an integer k and its string
 * form is exact (`1.2`, not `1.2000000000000002`) - which is why the gate can compare the output as a
 * string. If the setting ever accepts continuous values, that comparison has to become numeric.
 */
export const applyFontScale = (tokens: string, scale: number): string => {
  assertFontScaleAnchor(tokens);
  return tokens.replace(FONT_SCALE_ANCHOR, `--font-scale: ${scale};`);
};
