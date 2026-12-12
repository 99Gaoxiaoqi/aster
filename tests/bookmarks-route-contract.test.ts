import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';

/**
 * The contract between the generated page and the route that answers it.
 *
 * `renderBookmarksPage` emits `?action=remove&url=...`; the route reads query parameters by name. Both
 * halves type-check, both have tests, and the page's Remove link still did nothing - which is exactly
 * what happened: the route read `notice` and nothing else, so pressing Remove re-rendered the same list.
 * No test could see it, because the two halves never referenced each other.
 *
 * These three checks were written for that bug and then lost when this file was rewritten from an
 * earlier snapshot. They are restored here with a note, because a gate that exists only in a message is
 * a gate that stops existing the next time somebody saves the file.
 */
// The route may live in the composition root or in `src/main/protocol/pages/` (#102). Reading only
// `index.ts` would make these checks pass by finding nothing once a page moves.
const routeSource = (): string => {
  const parts = [readFileSync(path.join(REPO_ROOT, 'src', 'main', 'index.ts'), 'utf8')];
  // #116: the shared table left the root; a page's style expression resolves through it.
  parts.push(readFileSync(path.join(REPO_ROOT, 'src', 'main', 'protocol', 'page-tokens.ts'), 'utf8'));
  const dir = path.join(REPO_ROOT, 'src', 'main', 'protocol', 'pages');
  for (const name of readdirSync(dir)) {
    if (name.endsWith('.ts')) parts.push(readFileSync(path.join(dir, name), 'utf8'));
  }
  return parts.join(String.fromCharCode(10));
};

test('the page and the route agree on the query parameters they use', () => {
  const page = readFileSync(path.join(REPO_ROOT, 'src', 'main', 'bookmarks-page.ts'), 'utf8');
  const route = routeSource();

  const emitted = new Set([...page.matchAll(/[?&]([a-z][a-z-]*)=/g)].map((match) => match[1]));
  assert.ok(emitted.size >= 2, 'no query parameters were found in the page module; if the format changed, this check is stale');

  // The route is the page function now (#102); the hostname test lives in the router table.
  const start = route.indexOf('export function bookmarksPage(');
  assert.ok(start !== -1, 'nothing renders aster://bookmarks any more; this check is stale');
  const branch = route.slice(start, start + 1500);
  const read = new Set([...branch.matchAll(/searchParams\.get\(\s*'([^']+)'/g)].map((match) => match[1]));

  const unread = [...emitted].filter((name) => !read.has(name)).sort();
  assert.deepEqual(
    unread,
    [],
    'the page builds links with these parameters but the route never reads them, so those links do nothing:\n  ' +
      unread.join('\n  '),
  );
});

test('a bookmark removal tells the shell, so the undo exists', () => {
  // The page cannot show an undo: it is a generated document with no bridge. If the route stops
  // broadcasting the removal, the bookmark is gone with no way back and the page's own test passes.
  const route = routeSource();
  const start = route.indexOf('export function bookmarksPage(');
  assert.ok(start !== -1, 'nothing renders aster://bookmarks any more; this check is stale');
  const branch = route.slice(start, start + 2000);
  assert.match(branch, /bookmark-removed/, 'the bookmarks route removes without telling the shell');
  assert.match(branch, /confirm/, 'the route no longer reads the confirmation parameter the page emits');
});

test('the page is given styles to render with', () => {
  // `style: ''` compiles, renders, and produces an unstyled list - a page that works and looks broken.
  const route = routeSource();
  const start = route.search(/renderBookmarksPage\(\{/);
  assert.ok(start !== -1, 'index.ts no longer calls renderBookmarksPage; this check is stale');

  // A window after the call, not a balanced-brace match: the call contains an arrow function whose body
  // also closes with `})`, and both earlier attempts stopped there and then reported "no style" about a
  // call that had one. Crude, and crude in the direction of finding the value rather than missing it.
  const window = route.slice(start, start + 2000);
  const style = /style:\s*([^,\n]+)/.exec(window);
  assert.ok(style !== null, 'the call passes no style at all');
  assert.notEqual(
    style[1].trim().replace(/^['"`]|['"`]$/g, ''),
    '',
    'the route passes an empty style string, so the page renders with no rules while BOOKMARKS_CSS sits unused',
  );
});

test('the style the route passes defines the variables the page uses', () => {
  // `style: BOOKMARKS_CSS` is not empty, so the check above passes - and the page still renders wrong:
  // every rule is `var(--surface)`, `var(--ink)` and so on, and none of those exist inside that string.
  // The result is black text on no background with invisible borders: a page that looks broken rather
  // than unstyled.
  const page = readFileSync(path.join(REPO_ROOT, 'src', 'main', 'bookmarks-page.ts'), 'utf8');
  const route = routeSource();

  const used = new Set([...page.matchAll(/var\((--[a-z-]+)/g)].map((match) => match[1]));
  assert.ok(used.size >= 4, 'the page css no longer uses custom properties; if it was rewritten, this check is stale');

  const start = route.search(/renderBookmarksPage\(\{/);
  const window = route.slice(start, start + 2000);
  const styleExpr = /style:\s*([^,\n]+)/.exec(window)?.[1] ?? '';

  // Resolve the names in the expression against constants declared in the same file. The body is taken
  // as a window after the declaration, not the declaration's own line: `const PAGE_TOKENS = \`` puts
  // every declaration on the following lines, and a line-scoped read found nothing and called a
  // complete palette missing.
  let haystack = styleExpr;
  for (const name of styleExpr.match(/\b[A-Z][A-Z0-9_]{2,}\b/g) ?? []) {
    const at = route.search(new RegExp('const\\s+' + name + '\\s*='));
    if (at !== -1) haystack += ' ' + route.slice(at, at + 4000);
  }
  // #46 S2b: the style expression names `pageTokens(...)`, not the constant, so the token table is one
  // call away. Follow that call explicitly - the function is camelCase, so a scan that only resolves
  // uppercase names in the expression would read BOOKMARKS_CSS as declaring nothing.
  if (/pageTokens\(/.test(styleExpr)) {
    const at = route.search(/const\s+PAGE_TOKENS\s*=/);
    const end = at === -1 ? -1 : route.indexOf(String.fromCharCode(10) + '`', at);
    if (at !== -1 && end > at) haystack += ' ' + route.slice(at, end + 2);
  }

  const undefinedVars = [...used].filter((name) => !new RegExp(name + '\\s*:').test(haystack)).sort();
  assert.deepEqual(
    undefinedVars,
    [],
    'the page css reads these variables but the style string the route passes never declares them:\n  ' +
      undefinedVars.join('\n  '),
  );
});
