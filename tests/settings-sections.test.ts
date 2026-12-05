import assert from 'node:assert/strict'
import { test } from 'node:test'

import { matchSettingsSections, resolveSettingsSection } from '../src/renderer/src/settings-sections.js'

/** Three panes in the shape the surface holds: a catalog key and the words a search may find. */
const SECTIONS = [
  { id: 'general', label: '常规', words: 'appearance 主题 theme' },
  { id: 'privacy', label: '隐私与权限', words: 'permissions 权限 clear' },
  { id: 'keys', label: '快捷键', words: 'shortcuts 键盘' }
]
const textOf = (section: (typeof SECTIONS)[number]): string => `${section.label} ${section.words}`

test('an empty or blank search leaves every pane, in the order it was declared', () => {
  for (const query of ['', '   ', '\t']) {
    assert.deepEqual(matchSettingsSections(SECTIONS, query, textOf), SECTIONS)
  }
})

test('a search finds a pane by its translated label and by keywords in either language', () => {
  const ids = (query: string): string[] => matchSettingsSections(SECTIONS, query, textOf).map((s) => s.id)
  assert.deepEqual(ids('快捷键'), ['keys'], 'the label in the interface language must match');
  assert.deepEqual(ids('shortcuts'), ['keys'], 'an English word must find a Chinese label');
  assert.deepEqual(ids('主题'), ['general'], 'a Chinese keyword must find a Chinese label');
  assert.deepEqual(ids('THEME'), ['general'], 'matching is case-insensitive');
  assert.deepEqual(ids('pane'), [], 'a word no pane carries matches nothing');
  assert.deepEqual(ids('zzzz'), [], 'no match is no match, not every pane');
})

test('the open pane follows the search: kept while shown, else the first, else none', () => {
  const shown = matchSettingsSections(SECTIONS, '权限', textOf)
  assert.equal(resolveSettingsSection(shown, 'privacy'), 'privacy', 'a pane the search kept stays open');
  assert.equal(resolveSettingsSection(shown, 'general'), 'privacy', 'a hidden pane gives way to the first match');
  assert.equal(resolveSettingsSection([], 'privacy'), null, 'nothing is shown when nothing matched');
  assert.equal(resolveSettingsSection(matchSettingsSections(SECTIONS, '', textOf), 'keys'), 'keys');
})
