/**
 * @kind regression
 *
 * The activity page's honesty rules: it may not call a window "everything", and it must not say the same
 * thing about three different empty states.
 *
 * Both are about a page that looks right while being wrong. `（全部 500 条）` is precise and false - the
 * store keeps at most `MAX_ENTRIES`, so once the log is longer than that, "全部" is a claim the page has no
 * way to check. And "还没有活动记录" over a filtered-to-nothing list tells the person their log is empty when
 * it is not, which is the same defect in a different sentence.
 *
 * Deliberately shape-based, not word-based: `全部` also appears as a filter chip and as the "看全部" link,
 * and both are legitimate. Only `全部 + a number + 条` claims a total, so only that shape is forbidden.
 *
 * Not covered: whether the page is reachable, and whether its links round-trip, which need the running app.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import type { ActivityEntry } from '../src/main/activity-log';
import { renderActivityPage } from '../src/main/activity-page';
import type { ActivityNote, ActivityOverview, ActivityThread, ObserverStatus } from '../src/shared/activity';

const escape = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char);

const entry = (index: number): ActivityEntry => ({
  at: Date.UTC(2026, 0, 2, 3, 4, index),
  kind: 'tool',
  label: `call ${index}`,
  ok: true
});

const entries = [entry(1), entry(2), entry(3)];

const render = (overrides: Partial<Parameters<typeof renderActivityPage>[0]> = {}): string =>
  renderActivityPage({ entries, notice: '', escape, style: '', now: Date.UTC(2026, 0, 2, 4), ...overrides });

test('the page never presents a number as the whole log, because it cannot know that', () => {
  // `total` comes from the caller and may be a rolling window (`MAX_ENTRIES`). The page has no way to tell
  // "all of history" from "the newest 500", so it may not use the word that means the former.
  for (const filter of [{ kind: '', query: '' }, { kind: 'tool', query: '' }, { kind: '', query: 'call' }]) {
    assert.doesNotMatch(
      render({ filter, total: 500 }),
      /全部\s*\d+\s*条/,
      `a window must not be presented as the whole log (filter ${JSON.stringify(filter)})`
    );
  }
});

test('the words it does use for a narrowed list still say what the list is narrowed from', () => {
  // The point is not to remove the information, it is to describe it correctly: "200 more not shown" is
  // usable, "全部 500" is not - the store caps at 500, so that number is a window too.
  const html = render({ filter: { kind: 'navigate', query: '' }, total: 500, window: 300 });
  assert.match(html, /0\s*条/, 'the shown count stays visible');
  const kept = render({ filter: { kind: 'tool', query: '' }, total: 500, window: 300 });
  assert.match(kept, /3\s*条/, 'a filter that keeps everything still says how many it shows');
  assert.match(html, /还有\s*200\s*条没显示/, 'how many were left out stays visible');
  assert.doesNotMatch(html, /共\s*\d+\s*条/, 'no total is claimed');
});

test('an empty list that was filtered says so, instead of reporting an empty log', () => {
  // "筛没了" and "从来没发生过" are different facts, and a person reading the first as the second thinks the
  // feature is broken.
  const filtered = render({ entries: [], filter: { kind: 'tool', query: '' }, total: 500 });
  assert.match(filtered, /没有符合条件的记录/);
  assert.doesNotMatch(filtered, /还没有活动记录/);
});

test('an empty list that was not filtered says the log has no records yet', () => {
  const empty = render({ entries: [], total: 0 });
  assert.match(empty, /还没有活动记录/);
  assert.doesNotMatch(empty, /没有符合条件/);
});

test('the filter chip and the clear-filter link keep their wording, because those are not claims', () => {
  // A shape-based rule has to leave these alone: they are the two legitimate uses of the same word, and a
  // test that forbade them would push somebody to rename the product to satisfy it.
  const filtered = render({ filter: { kind: 'tool', query: '' }, total: 500 });
  assert.match(filtered, />全部</, 'the chip that clears the filter is still labelled 全部');
  const empty = render({ entries: [], filter: { kind: 'tool', query: '' }, total: 500 });
  assert.match(empty, /看全部/, 'the way back from an empty filter result is still offered');
});

test('clearing the activity log is one press, and the undo belongs to the shell', () => {
  const html = render({ filter: { kind: 'tool', query: '' }, total: 1 });
  assert.match(html, /清空记录/);
  assert.doesNotMatch(html, /confirm=yes/, 'the page still asks for a second press');
});

const note = (overrides: Partial<ActivityNote> = {}): ActivityNote => ({
  id: 1,
  blockId: 1,
  model: 'pi/model',
  goal: '比较三月的机票',
  summary: '看了三家航司，记下第二周的价格。',
  status: 'ongoing',
  pages: [{ visitId: 1, url: 'https://airline.example/fares', title: '三月票价', at: Date.UTC(2026, 0, 2, 3, 4) }],
  threadId: 1,
  startedAt: Date.UTC(2026, 0, 2, 3, 4),
  endedAt: Date.UTC(2026, 0, 2, 3, 30),
  hosts: ['airline.example'],
  withAgent: false,
  createdAt: Date.UTC(2026, 0, 2, 4)
});

const thread = (overrides: Partial<ActivityThread> = {}): ActivityThread => ({
  id: 1,
  title: '三月的旅行',
  status: 'ongoing',
  progress: '在比价，准备订周二那班',
  createdAt: Date.UTC(2026, 0, 2, 3),
  lastActiveAt: Date.UTC(2026, 0, 2, 4),
  noteCount: 2,
  ...overrides
});

const observer = (overrides: Partial<ObserverStatus> = {}): ObserverStatus => ({
  state: 'idle',
  model: 'pi/model',
  queued: 0,
  failed: 0,
  error: null,
  ...overrides
});

const overview = (status = observer()): ActivityOverview => ({
  days: [
    {
      date: '2026-01-02',
      notes: [note()],
      pending: [
        {
          blockId: 2,
          startedAt: Date.UTC(2026, 0, 2, 6),
          endedAt: Date.UTC(2026, 0, 2, 6, 30),
          state: 'queued',
          pages: [{ title: '某页', host: 'news.example', url: 'https://news.example/a', ms: 60_000 }],
          visits: 2
        }
      ]
    }
  ],
  threads: [thread()],
  observer: status,
  more: false
});

test('the page offers the three sections and the log as addressable views', () => {
  const html = render({ view: 'overview', overview: overview() });
  assert.match(html, /概览/);
  assert.match(html, /线程/);
  assert.match(html, /摘要/);
  assert.match(html, /\?view=log/);
  assert.match(html, /比较三月的机票/, 'the overview shows the day\'s note');
  assert.match(html, /待整理·?\s*1\s*个页面|待整理 · 1 个页面/, 'the pending block is visible as pending, not as a note');
});

test('the threads view lists progress and how many notes stand behind it', () => {
  const html = render({ view: 'threads', threads: [thread()], observer: observer() });
  assert.match(html, /三月的旅行/);
  assert.match(html, /在比价，准备订周二那班/);
  assert.match(html, /2 条笔记/);
  assert.match(html, /进行中/);
});

test('the notes view carries the summary, its sites and a way to exclude the site', () => {
  const html = render({ view: 'notes', notes: [note()], observer: observer() });
  assert.match(html, /看了三家航司/);
  assert.match(html, /airline\.example/);
  assert.match(html, /action=exclude&amp;site=airline\.example/);
  assert.match(html, /不再记录此站/);
});

test('a failed write-up says what the model said and offers both ways out', () => {
  const failed = observer({ state: 'failed', failed: 1, error: 'HTTP 401: invalid api key' });
  const html = render({ view: 'overview', overview: overview(failed), observer: failed });
  assert.match(html, /摘要没能生成/);
  assert.match(html, /HTTP 401: invalid api key/);
  assert.match(html, /action=retry/);
  assert.match(html, /action=settings/);
  assert.match(html, /模型设置/);
});

test('a working observer and a queued block are stated without pretending to be an error', () => {
  const working = render({ view: 'notes', notes: [], observer: observer({ state: 'working' }) });
  assert.match(working, /正在整理/);
  assert.doesNotMatch(working, /摘要没能生成/);
  const queued = render({ view: 'threads', threads: [], observer: observer({ queued: 3 }) });
  assert.match(queued, /3 段等待整理/);
  assert.match(queued, /还没有成形的线程/);
});

test('queued site learning work is shown in the overview with its task escaped', () => {
  const jobs = [
    { site: 'shop.example', kind: 'recon' as const, task: 'Find <b>the API</b> for the catalogue.', queued: '2026-12-06' },
    { site: 'news.example', kind: 'verify' as const, task: 'Check the login steps still work.', queued: '2026-12-06' }
  ];
  const html = render({ view: 'overview', lang: 'en', siteJobs: jobs });
  assert.match(html, /Site learning jobs/);
  assert.match(html, /shop\.example/);
  assert.match(html, /Find endpoints/, 'a kind is named, not shown as its wire value');
  assert.match(html, /Check again/);
  assert.match(html, /&lt;b&gt;the API&lt;\/b&gt;/);
  assert.doesNotMatch(html, /<b>the API<\/b>/, 'a task on disk is data, never markup');
  assert.doesNotMatch(html, /Nothing recent to summarise/, 'jobs alone are not an empty page');
});

