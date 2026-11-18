/**
 * @kind regression
 *
 * The three rules that decide what history contributes to the command palette.
 *
 * None of this is visible in a screenshot: a one-character query that does not ask the store looks exactly
 * like a query with no matches, a missing visit count looks like a page visited once, and history ranked
 * above tabs looks like a lucky ordering.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

// A stub translator: it returns the key, with params appended, so an assertion can name the key rather than
// depend on the wording. The real translations live in messages.ts and are checked by the catalog gate.
const t = (key: string, params?: Record<string, string | number>): string =>
  params === undefined ? key : key + ' ' + Object.values(params).join(' ')

import { HISTORY_ROWS, MIN_QUERY, historyRow, historyRows, orderResults, worthAsking } from '../src/renderer/src/palette-history';

const visit = (url: string, title: string, visitCount = 1, visitedAt = 1) => ({ url, title, visitCount, visitedAt });

test('a query shorter than two characters does not wake the history store', () => {
  assert.equal(worthAsking(''), false);
  assert.equal(worthAsking('g'), false, 'one character is typed in every session and is worth nothing here');
  assert.equal(worthAsking('gi'), true);
});

test('whitespace does not count toward the query length', () => {
  // Two spaces pass a bare length check while meaning nothing; the store would be asked to search for "  ".
  assert.equal(worthAsking('  '), false);
  assert.equal(worthAsking(' g '), false, 'trimming happens before the comparison, not after');
  assert.equal(worthAsking(' git '), true);
});

test('the row keeps the title as its label, and falls back to the host when there is no title', () => {
  assert.equal(historyRow(visit('https://github.com/a', 'anthropics'), t).label, 'anthropics');
  assert.equal(historyRow(visit('https://github.com/a', '   '), t).label, 'github.com', 'a blank line in a list reads as a bug');
});

test('the detail drops the scheme, because two pages of one site differ after the host', () => {
  assert.equal(historyRow(visit('https://github.com/a/b', 'x'), t).detail, 'github.com/a/b');
  // Any `scheme://` is stripped, internal pages included: `aster://history` reads as `history`. That is a
  // consequence worth pinning down rather than glossing over - the row's label still says what the page is,
  // and the alternative (special-casing our own schemes) buys a distinction nobody compares in this list.
  assert.equal(historyRow(visit('aster://history', 'History'), t).detail, 'history');
});

test('a visit count appears only when it says something', () => {
  assert.equal(historyRow(visit('https://a.example/', 'a', 1), t).detail, 'a.example/', 'one visit is the default and is noise');
  assert.equal(historyRow(visit('https://a.example/', 'a', 7), t).detail, 'a.example/ · palette.visitCount 7');
});

test('the row id is derived from the url, so the same page cannot appear twice', () => {
  assert.equal(historyRow(visit('https://a.example/', 'a'), t).id, 'history-https://a.example/');
  assert.equal(historyRow(visit('https://a.example/', 'renamed'), t).id, 'history-https://a.example/');
});

test('the list is capped, and the cap keeps the store’s ranking rather than re-sorting it', () => {
  const visits = [visit('https://a/', 'a'), visit('https://b/', 'b'), visit('https://c/', 'c'), visit('https://d/', 'd')];
  const rows = historyRows(visits, t, 3);

  assert.equal(rows.length, HISTORY_ROWS);
  assert.deepEqual(
    rows.map((row) => row.url),
    ['https://a/', 'https://b/', 'https://c/'],
    'the store already ranked these; a second sort here would silently undo the domain-prefix rule',
  );
});

test('a zero or negative cap yields nothing rather than everything', () => {
  assert.deepEqual(historyRows([visit('https://a/', 'a')], t, 0), [], 'slice(0, -1) would drop only the last row, not all of them');
  assert.deepEqual(historyRows([visit('https://a/', 'a')], t, -5), []);
});

test('results come back as tabs, then history, then commands', () => {
  type Row = { kind: 'tab' | 'action'; id: string };
  const tabs: Row[] = [{ kind: 'tab', id: 't1' }];
  const history = [{ kind: 'history' as const, id: 'h1' }];
  const actions: Row[] = [{ kind: 'action', id: 'a1' }];

  assert.deepEqual(
    orderResults(tabs, history, actions).map((row) => row.id),
    ['t1', 'h1', 'a1'],
    'someone who typed half a title wants the tab they already have before a page from last week',
  );
});

test('an empty history keeps the other two groups in place', () => {
  type Row = { kind: 'tab' | 'action'; id: string };
  const tabs: Row[] = [{ kind: 'tab', id: 't1' }];
  const actions: Row[] = [{ kind: 'action', id: 'a1' }];
  assert.deepEqual(orderResults(tabs, [], actions).map((row) => row.id), ['t1', 'a1']);
});

test('the minimum query length is not re-derived from the component', () => {
  // If someone changes MIN_QUERY to 1, the first test above goes red - which is the point of exporting it.
  assert.equal(MIN_QUERY, 2);
});
