/**
 * @kind regression
 *
 * The address bar's opinion about where you meant to go, and the two numbers the history page shows.
 *
 * These tests exist because the two defects they describe are invisible in a screenshot: a folded log that
 * keeps only the newest visit still looks like a working suggestion list, and a single total still looks
 * like a count. Both only show up when you ask "how many times" and "whose".
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, test } from 'node:test';

import { MAX_SUGGESTIONS, MAX_VISITS, countByOwner, matchTier, mergeByUrl, rankForAddressBar, trimToLimit } from '../src/main/history-rank';
import { HistoryStore } from '../src/main/history-store';

const dirs: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), `aster-history-${process.env.ASTER_TEST_RUN ?? 'manual'}-`));
  dirs.push(dir);
  return dir;
};
after(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const visit = (url: string, visitedAt: number, extra: { title?: string; owner?: 'user' | 'agent' } = {}) => ({
  url,
  title: extra.title ?? url,
  visitedAt,
  ...(extra.owner ? { owner: extra.owner } : {}),
});

test('folding by url keeps the count, the newest time and the first time - not just the newest', () => {
  const folded = mergeByUrl([
    visit('https://example.com/a', 100),
    visit('https://example.com/a', 300),
    visit('https://example.com/a', 200),
  ]);

  assert.equal(folded.length, 1);
  assert.equal(folded[0]?.visitCount, 3, 'a page opened four times is not a page opened once');
  assert.equal(folded[0]?.visitedAt, 300);
  assert.equal(folded[0]?.firstVisitedAt, 100);
});

test('the newest title wins, because a renamed page should be offered under its new name', () => {
  const folded = mergeByUrl([
    visit('https://example.com/doc', 100, { title: 'Old name' }),
    visit('https://example.com/doc', 200, { title: 'New name' }),
  ]);
  assert.equal(folded[0]?.title, 'New name');
});

test('a domain prefix outranks a substring match - the case this ranking exists for', () => {
  const ranked = rankForAddressBar(
    [
      visit('https://blog.example.org/posts/2024/git-rebase', 500, { title: 'How git rebase works' }),
      visit('https://github.com/anthropics', 100, { title: 'anthropics' }),
    ],
    'git',
  );

  assert.equal(ranked[0]?.url, 'https://github.com/anthropics', 'the domain that starts with the query comes first');
  assert.equal(ranked[1]?.url, 'https://blog.example.org/posts/2024/git-rebase');
});

test('a host that merely contains the letters loses to a host that starts with them', () => {
  // The discriminating case: "digit.example" contains "git", so a matcher that fell back to substring
  // matching would rank it by visit count and put it first. Only prefix matching keeps github.com on top.
  const ranked = rankForAddressBar(
    [
      visit('https://digit.example/one', 900),
      visit('https://digit.example/one', 800),
      visit('https://github.com/anthropics', 100),
    ],
    'git',
  );

  assert.equal(ranked[0]?.url, 'https://github.com/anthropics');
});

test('a query that reaches into the path still ranks by where it landed, not by recency', () => {
  const ranked = rankForAddressBar(
    [
      visit('https://blog.example.org/notes', 900, { title: 'github.com/ant is mentioned here' }),
      visit('https://github.com/anthropics/claude', 100, { title: 'claude' }),
    ],
    'github.com/ant',
  );

  assert.equal(ranked[0]?.url, 'https://github.com/anthropics/claude');
  assert.equal(matchTier(visit('https://github.com/anthropics/claude', 1), 'github.com/ant'), 2);
});

test('within one tier, the page visited more often comes first', () => {
  const ranked = rankForAddressBar(
    [
      visit('https://github.com/b', 900),
      visit('https://github.com/a', 100),
      visit('https://github.com/a', 200),
    ],
    'git',
  );

  assert.deepEqual(ranked.map((entry) => entry.url), ['https://github.com/a', 'https://github.com/b']);
});

test('www is not a different site from the bare host', () => {
  // Folding happens before matching, so typing the domain exactly is the strongest match for both forms.
  // The point of the test is that they agree; asserting a weaker tier would have hidden the fold.
  assert.equal(matchTier(visit('https://www.github.com/x', 1), 'github.com'), 0);
  assert.equal(matchTier(visit('https://github.com/x', 1), 'github.com'), 0);
});

test('an entry that does not match the query is not offered at all', () => {
  const ranked = rankForAddressBar([visit('https://example.com/', 1, { title: 'unrelated' })], 'github');
  assert.deepEqual(ranked, [], 'a suggestion list that offers non-matches is a list of everything');
});

test('an empty query returns the most recent urls, folded', () => {
  const ranked = rankForAddressBar(
    [visit('https://a.example/', 100), visit('https://b.example/', 200), visit('https://a.example/', 300)],
    '',
  );
  assert.deepEqual(ranked.map((entry) => entry.url), ['https://a.example/', 'https://b.example/']);
});

test('the suggestion cap holds even when asked for more', () => {
  const many = Array.from({ length: MAX_SUGGESTIONS + 20 }, (_, index) => visit(`https://example.com/${index}`, index));
  assert.equal(rankForAddressBar(many, 'example', 10_000).length, MAX_SUGGESTIONS);
});

test('the two counts are separate, and a line written before the field existed is a user visit', () => {
  const counts = countByOwner([
    visit('https://a.example/', 1),
    visit('https://b.example/', 2, { owner: 'agent' }),
    visit('https://c.example/', 3, { owner: 'user' }),
  ]);
  assert.deepEqual(counts, { user: 2, agent: 1 });
});

test('trimming keeps the newest visits and drops the oldest', () => {
  const kept = trimToLimit([visit('https://old.example/', 1), visit('https://new.example/', 3), visit('https://mid.example/', 2)], 2);
  assert.deepEqual(kept.map((entry) => entry.url), ['https://mid.example/', 'https://new.example/']);
});

test('the store folds repeated visits of the same url into one suggestion with a count', () => {
  const file = path.join(scratch(), 'history.jsonl');
  const store = new HistoryStore(file);
  store.append({ url: 'https://github.com/a', title: 'a' });
  store.append({ url: 'https://github.com/a', title: 'a again' });

  const suggestion = store.suggest({ query: 'github' });
  assert.equal(suggestion.length, 1);
  assert.equal(suggestion[0]?.visitCount, 2);
  assert.equal(suggestion[0]?.title, 'a again', 'the newest title wins in the store too');
});

test('the store reports agent and user visits separately, and defaults to user', () => {
  const file = path.join(scratch(), 'history.jsonl');
  const store = new HistoryStore(file);
  store.append({ url: 'https://a.example/', title: 'a' });
  store.append({ url: 'https://b.example/', title: 'b', owner: 'agent' });

  assert.deepEqual(store.counts(), { user: 1, agent: 1 });
});

test('a history file written before the owner field existed still counts as the user', () => {
  const file = path.join(scratch(), 'history.jsonl');
  writeFileSync(
    file,
    JSON.stringify({ id: 'legacy', title: 'old', url: 'https://old.example/', visitedAt: 1, kind: 'visit' }) + '\n',
    'utf8',
  );

  const store = new HistoryStore(file);
  assert.deepEqual(store.counts(), { user: 1, agent: 0 });
  assert.equal(store.suggest({ query: 'old' }).length, 1);
});

test('the log stops growing at the cap instead of being an endless stream', () => {
  const file = path.join(scratch(), 'history.jsonl');
  const store = new HistoryStore(file);
  for (let index = 0; index < MAX_VISITS + 3; index += 1) {
    store.append({ url: `https://example.com/${index}`, title: `page ${index}` });
  }

  assert.equal(store.count(), MAX_VISITS, 'the cap is the file, not a filter applied when reading');
  const lines = readFileSync(file, 'utf8').split('\n').filter(Boolean);
  assert.equal(lines.length, MAX_VISITS);
  assert.match(lines[lines.length - 1] ?? '', new RegExp(`example\\.com/${MAX_VISITS + 2}`), 'the newest survives');
});

test('suggestions never go stale: a cached list is dropped by every mutation', () => {
  const file = path.join(scratch(), 'history.jsonl');
  const store = new HistoryStore(file);
  store.append({ url: 'https://first.example/', title: 'first' });

  assert.equal(store.suggest({ query: 'second' }).length, 0, 'premise: the second url is not there yet');
  assert.equal(store.suggest({ query: 'first' }).length, 1, 'this call fills the cache');

  store.append({ url: 'https://second.example/', title: 'second' });
  assert.equal(store.suggest({ query: 'second' }).length, 1, 'an append must not be invisible to the cache');

  const id = store.list({ limit: 1 })[0]?.id ?? '';
  assert.equal(store.delete(id), true);
  assert.equal(store.suggest({ query: 'second' }).length, 0, 'a delete must not leave the deleted url cached');

  store.clear();
  assert.deepEqual(store.suggest({ query: '' }), [], 'a clear must empty the cache too');
});

test('folded suggestions arrive newest-first when the query does not discriminate', () => {
  const ranked = rankForAddressBar([visit('https://b.example/', 10), visit('https://a.example/', 20)], 'example');
  assert.deepEqual(ranked.map((entry) => entry.url), ['https://a.example/', 'https://b.example/']);
});
