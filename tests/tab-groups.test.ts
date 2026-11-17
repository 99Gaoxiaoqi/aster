/**
 * @kind regression
 *
 * The four invariants that make "grouped by purpose" a view rather than a rearrangement.
 *
 * Every one of these protects against a failure the person cannot describe: a missing tab reads as "it
 * closed itself", a reordered tab reads as "the list is jumpy", and a wrong heading reads as "this app
 * does not understand my work". None of them throw; all of them are silent.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { PURPOSE_LABEL, PURPOSE_ORDER, classifyTab, groupTabs, planTabGroups, worthGrouping } from '../src/shared/tab-groups';

const tab = (url: string, id = url) => ({ id, url });

test('each purpose comes from one rule that can be read out loud', () => {
  assert.equal(classifyTab('https://github.com/anthropics/aster'), 'code');
  assert.equal(classifyTab('https://docs.github.com/en/repos'), 'docs', 'a docs subdomain beats the forge host');
  assert.equal(classifyTab('https://mail.google.com/mail/u/0'), 'work');
  assert.equal(classifyTab('https://www.zhihu.com/question/1'), 'social');
  assert.equal(classifyTab('https://item.jd.com/1.html'), 'shopping');
  assert.equal(classifyTab('https://www.youtube.com/watch?v=1'), 'media');
  assert.equal(classifyTab('https://example.com/'), 'other');
});

test('a path can decide the purpose on a host the table has never heard of', () => {
  assert.equal(classifyTab('https://git.example.internal/team/repo/pull/42'), 'code');
  assert.equal(classifyTab('https://internal.example/docs/onboarding'), 'docs');
  assert.equal(classifyTab('https://example.com/manual/quickstart'), 'docs');
});

test('a pdf is documentation wherever it lives', () => {
  assert.equal(classifyTab('https://example.com/files/paper.pdf'), 'docs');
});

test('www is folded, and a bare domain matches its own subdomains', () => {
  assert.equal(classifyTab('https://www.github.com/a'), 'code');
  assert.equal(classifyTab('https://gist.github.com/a'), 'code', 'a subdomain of a known host keeps the purpose');
  assert.equal(classifyTab('https://notgithub.com/a'), 'other', 'a look-alike host is not the same host');
});

test('anything unparsable is other rather than a guess', () => {
  for (const raw of ['aster://history', 'about:blank', '', 'not a url', 'file:///C:/tmp/a.html', 'mailto:a@b.c']) {
    assert.equal(classifyTab(raw), 'other', `${raw} must not be guessed into a purpose`);
  }
});

test('every tab appears exactly once, and in its original order', () => {
  const tabs = [
    tab('https://github.com/a', 'a'),
    tab('https://example.com/x', 'b'),
    tab('https://github.com/c', 'c'),
    tab('https://www.youtube.com/watch?v=1', 'd'),
  ];

  const groups = groupTabs(tabs);
  const seen = groups.flatMap((group) => group.tabs.map((entry) => entry.id));

  assert.deepEqual(seen.slice().sort(), ['a', 'b', 'c', 'd'], 'grouping is a view: nothing may disappear or duplicate');
  assert.deepEqual(
    groups.find((group) => group.purpose === 'code')?.tabs.map((entry) => entry.id),
    ['a', 'c'],
    'inside one section the original order survives - sorting by recency would make the list jump while typing',
  );
});

test('the group order is the fixed order, and Other is always last', () => {
  const groups = groupTabs([
    tab('https://example.com/x'),
    tab('https://www.youtube.com/1'),
    tab('https://github.com/a'),
  ]);

  assert.deepEqual(
    groups.map((group) => group.purpose),
    ['code', 'media', 'other'],
    'a list that reorders itself by recency is worse than a list in a slightly wrong order',
  );
  assert.deepEqual(PURPOSE_ORDER.at(-1), 'other');
});

test('empty sections are left out rather than shown as empty headings', () => {
  const groups = groupTabs([tab('https://github.com/a'), tab('https://github.com/b')]);
  assert.deepEqual(groups.map((group) => group.purpose), ['code'], 'an empty "Shopping" row would push real tabs down');
});

test('every purpose has a label, and the labels are distinct', () => {
  const labels = PURPOSE_ORDER.map((purpose) => PURPOSE_LABEL[purpose]);
  assert.equal(labels.length, new Set(labels).size);
  for (const label of labels) assert.match(label, /^\S+$/);
  assert.equal(PURPOSE_LABEL.other, 'Unsorted', 'not "Other": that reads like a bin, and this section is "rules do not cover it"');
});

test('each heading carries its own count, so the sections add up in front of the reader', () => {
  const groups = groupTabs([
    tab('https://github.com/a'),
    tab('https://github.com/b'),
    tab('https://example.com/x'),
  ]);

  assert.deepEqual(
    groups.map((group) => group.heading),
    ['Code 2', 'Unsorted 1'],
    'a heading without a count is a claim nobody can check',
  );
  const total = groups.reduce((sum, group) => sum + group.tabs.length, 0);
  assert.equal(total, 3, 'the counts have to add up to the list they describe');
});

test('grouping is skipped when it would say nothing', () => {
  assert.equal(worthGrouping([]), false);
  assert.equal(worthGrouping([tab('https://github.com/a')]), false, 'one tab needs no heading');
  assert.equal(worthGrouping([tab('https://example.com/a'), tab('https://example.com/b')]), false, 'all-unsorted is not a grouping');
  assert.equal(worthGrouping([tab('https://github.com/a'), tab('https://github.com/b')]), false, 'one section is the flat list plus a row of pixels');
  assert.equal(worthGrouping([tab('https://github.com/a'), tab('https://example.com/b')]), true, 'two sections is the smallest thing worth a heading');
});

test('twenty samples in, twenty samples out - every one accounted for exactly once', () => {
  const urls = [
    'https://github.com/a/b',
    'https://docs.github.com/en/rest',
    'https://stackoverflow.com/questions/1',
    'https://git.example.internal/x/pull/3',
    'https://developer.mozilla.org/en-US/docs/Web',
    'https://internal.example/manual/onboarding',
    'https://example.com/paper.pdf',
    'https://mail.google.com/mail/u/0',
    'https://linear.app/team/issue/1',
    'https://www.zhihu.com/question/1',
    'https://x.com/someone',
    'https://item.taobao.com/item.htm?id=1',
    'https://www.amazon.co.jp/dp/1',
    'https://www.youtube.com/watch?v=1',
    'https://space.bilibili.com/1',
    'https://example.com/',
    'aster://history',
    'about:blank',
    'not a url',
    'https://weird.example:8443/deep/path?q=1',
  ];

  const tabs = urls.map((url, index) => ({ id: index, url }));
  const layout = planTabGroups(tabs);
  assert.equal(layout.mode, 'grouped');

  const seen = layout.mode === 'grouped' ? layout.groups.flatMap((group) => group.tabs.map((tab) => tab.id)) : [];
  assert.equal(seen.length, urls.length, 'the sections must describe twenty tabs, not nineteen');
  assert.deepEqual([...seen].sort((a, b) => a - b), urls.map((_, index) => index), 'no duplicates and no omissions');
});

test('the fallback is a decision, not a memory: a classifier that drops a tab forces the flat list', () => {
  // The real classifier always returns a purpose in the taxonomy, so the "sections do not add up" branch is
  // unreachable through it. Injecting one that returns an unknown purpose is the only way to see it work -
  // and it has to end in the flat list plus a named reason, not in a list missing a tab.
  const tabs = [
    { id: 'a', url: 'https://github.com/a' },
    { id: 'b', url: 'https://github.com/b' },
  ];
  const layout = planTabGroups(tabs, () => 'nosuchpurpose' as never);

  assert.deepEqual(layout, { mode: 'flat', reason: 'inconsistent' }, 'a dropped tab must never be drawn as a shorter list');
});

test('flat reasons are named, because the renderer has to be able to say why', () => {
  assert.deepEqual(planTabGroups([]), { mode: 'flat', reason: 'fewer-than-two' });
  assert.deepEqual(planTabGroups([{ id: 1, url: 'https://github.com/a' }]), { mode: 'flat', reason: 'fewer-than-two' });
  assert.deepEqual(
    planTabGroups([
      { id: 1, url: 'https://example.com/a' },
      { id: 2, url: 'https://example.com/b' },
    ]),
    { mode: 'flat', reason: 'single-purpose' },
    'two tabs, both unsorted: one heading over one section says nothing',
  );
  assert.deepEqual(
    planTabGroups([
      { id: 1, url: 'https://github.com/a' },
      { id: 2, url: 'https://github.com/b' },
    ]),
    { mode: 'flat', reason: 'single-purpose' },
    'one real purpose is still one section',
  );
});