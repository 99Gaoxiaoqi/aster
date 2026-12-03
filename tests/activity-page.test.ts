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

test('clearing the activity log takes two presses, and cancelling keeps the filter', () => {
  const first = render({ filter: { kind: 'tool', query: '' }, total: 1 });
  assert.match(first, /清空记录/);
  assert.doesNotMatch(first, /confirm=yes/, 'the first link already confirms the clear');

  const second = render({ filter: { kind: 'tool', query: '' }, total: 1, showClearConfirm: true });
  assert.match(second, /确认清空记录/);
  assert.match(second, /confirm=yes/);
  const cancel = /class="quiet" href="([^"]+)"/.exec(second);
  assert.ok(cancel !== null, 'there is no way back from the confirmation');
  assert.match(cancel[1], /kind=tool/, 'cancelling drops the filter the person was looking at');
});
