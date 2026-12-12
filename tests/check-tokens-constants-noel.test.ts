import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';

// The tests are copied to a temp folder before they run, so the repo has to be named explicitly.
// `ASTER_REPO_ROOT` is set by the runner; deriving the path from this file would point at the copy.
const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';

interface CssBlock {
  name: string;
  css: string;
  line: number;
}

interface Violation {
  line: number;
  rule?: string;
  selector?: string;
}

interface Checker {
  PAGE_FONT_STEPS: string[];
  exportedCssBlocks: (source: string) => CssBlock[];
  borrowedTokens: (source: string) => { tokens: Map<string, string> | null; problem: string | null };
  sharedTokenTemplate: (source: string, name?: string) => string;
  tokenValues: (css: string) => Map<string, string>;
  checkCss: (
    css: string,
    lineOffset?: number,
    options?: { fontSteps?: string[]; tokens?: Map<string, string> },
  ) => { violations: Violation[] };
}

let cached: Checker | null = null;
const checker = async (): Promise<Checker> => {
  if (!cached) {
    const url = pathToFileURL(path.join(REPO_ROOT, 'scripts', 'check-tokens.mjs')).href;
    cached = (await import(url)) as Checker;
  }
  return cached;
};

test('a CSS constant is read even though it never appears inside a <style> tag', async () => {
  const source = ['export const SOME_CSS = `', '.row { color: var(--ink); }', '`'].join('\n');
  const blocks = (await checker()).exportedCssBlocks(source);
  assert.equal(blocks.length, 1);
  assert.equal(blocks[0].name, 'SOME_CSS');
  assert.match(blocks[0].css, /var\(--ink\)/);
  assert.equal(blocks[0].line, 1, 'the block starts on the line that opens the backtick');
});

test('a template literal that is not CSS is left alone', async () => {
  const source = ['export const PAGE = `', '<main>hello</main>', '`'].join('\n');
  assert.deepEqual((await checker()).exportedCssBlocks(source), []);
});

test('a colour literal inside a CSS constant is a violation, with a line a person can open', async () => {
  const source = ['export const BAD_CSS = `', '.row {', '  color: #ff0000;', '}', '`'].join('\n');
  const api = await checker();
  const [block] = api.exportedCssBlocks(source);
  const result = api.checkCss(block.css, block.line - 1);
  assert.equal(result.violations.length, 1);
  assert.equal(result.violations[0].line, 3, 'the violation points at the source line, not the block-relative one');
});

test('the real bookmarks stylesheet is on the scan surface and is clean today', async () => {
  const api = await checker();
  const source = readFileSync(path.join(REPO_ROOT, 'src', 'main', 'bookmarks-page.ts'), 'utf8');
  const blocks = api.exportedCssBlocks(source);
  assert.ok(blocks.length >= 1, 'BOOKMARKS_CSS was not found, so this check judged nothing');
  assert.ok(
    blocks.some((block) => block.name === 'BOOKMARKS_CSS'),
    'the constant the page actually renders with was not among the blocks',
  );
  // The page module is only half the stylesheet: `pageTokens(scale)` prefixes it when it renders, and
  // since #46 its font sizes read `var(--font-scale)`, which lives in the shared table. #116 moved that
  // table to `protocol/page-tokens.ts`; hand it in, or every scaled font-size reads as undefined.
  const table = api.sharedTokenTemplate(
    readFileSync(path.join(REPO_ROOT, 'src', 'main', 'protocol', 'page-tokens.ts'), 'utf8'),
  );
  assert.ok(table.length > 0, 'PAGE_TOKENS was not found in protocol/page-tokens.ts');
  const tokens = api.tokenValues(table);
  const violations = blocks.flatMap((block) =>
    api.checkCss(block.css, block.line - 1, {
      fontSteps: api.PAGE_FONT_STEPS,
      tokens,
    }).violations,
  );
  assert.deepEqual(violations, [], `bookmarks CSS has colour literals: ${JSON.stringify(violations)}`);
});

test('a registered pill is still a pill - a permission that outlives its reason is removed', async () => {
  const api = await checker();
  const css = readFileSync(path.join(REPO_ROOT, 'src', 'renderer', 'src', 'styles.css'), 'utf8');
  const register: string[] = (api as unknown as { PILL_SELECTORS: string[] }).PILL_SELECTORS ?? [];
  assert.ok(register.length >= 1, 'the pill registry is empty, so this check judged nothing');

  const lost: string[] = [];
  for (const selector of register) {
    const lines = css.split(/\r?\n/);
    const starts = lines.map((line, index) => (line.trim().startsWith(`${selector} {`) || line.trim().startsWith(`${selector},`) ? index : -1)).filter((index) => index >= 0);
    if (starts.length === 0) {
      lost.push(`${selector}: no rule uses this selector`);
      continue;
    }
    const radii: string[] = [];
    for (const start of starts) {
      for (let index = start; index < lines.length; index += 1) {
        if (lines[index].trim() === '}') break;
        const match = /border-radius:\s*([^;]+);/.exec(lines[index]);
        if (match) radii.push(match[1].trim());
      }
    }
    const pill = radii.some((value) => /^999px$/.test(value));
    if (!pill) lost.push(`${selector}: border-radius is ${radii.join(', ') || 'unset'}, not 999px`);
  }

  assert.deepEqual(lost, [], `these selectors are allowed a pill radius but no longer use one, so the permission is stale:\n  ${lost.join('\n  ')}`);
});
