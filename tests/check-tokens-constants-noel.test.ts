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
  exportedCssBlocks: (source: string) => CssBlock[];
  checkCss: (css: string, lineOffset?: number) => { violations: Violation[] };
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
  const violations = blocks.flatMap((block) => api.checkCss(block.css, block.line - 1).violations);
  assert.deepEqual(violations, [], `bookmarks CSS has colour literals: ${JSON.stringify(violations)}`);
});
