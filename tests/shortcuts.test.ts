/**
 * @kind regression
 *
 * The keyboard layer is the one surface nobody can check by reading the code: a key that parses
 * wrongly registers nothing, and a key that matches too loosely fires when the user meant something
 * else. Both are silent - the app simply does nothing, or does the wrong thing - so they are pinned
 * here, on the two pure functions, where a wrong answer costs nothing to find.
 *
 * Written from `src/main/shortcuts.ts` (Susan's file) rather than from a description of it: three of
 * these cases exist because the implementation answers them in a specific way, and a test that only
 * restates the happy path would pass on a broken matcher.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { ACTIONS } from '../src/shared/actions';
import { inspectShortcuts, matches, parseAccelerator } from '../src/main/shortcuts';

/** A keystroke as Electron reports it, with everything not mentioned held down by default: nothing. */
const press = (key: string, held: Partial<Record<'control' | 'meta' | 'shift' | 'alt', boolean>> = {}) => ({
  key,
  control: held.control ?? false,
  meta: held.meta ?? false,
  shift: held.shift ?? false,
  alt: held.alt ?? false,
});

test('every accelerator in the table parses, and none of them shares a key', () => {
  const report = inspectShortcuts();

  assert.deepEqual(
    report.unparsed,
    [],
    `these accelerators do not parse, so the key would register nothing: ${report.unparsed
      .map((entry) => `${entry.id} (${entry.accelerator})`)
      .join(', ')}`,
  );
  assert.deepEqual(
    report.conflicts,
    [],
    `two actions claim the same key: ${report.conflicts.map((c) => `${c.accelerator} -> ${c.ids.join(' / ')}`).join('; ')}`,
  );

  // The report is only worth trusting if it looked at the whole table.
  const withKeys = ACTIONS.filter((action) => action.accelerator !== null).length;
  assert.equal(report.registered.length, withKeys, 'the report must account for every accelerator in ACTIONS');
});

test('two actions written differently but meaning one key are a conflict', () => {
  const report = inspectShortcuts([
    { id: 'tabs:create', label: { zh: 'a', en: 'a' }, accelerator: 'CmdOrCtrl+T', scope: 'app' },
    { id: 'tabs:close', label: { zh: 'b', en: 'b' }, accelerator: 'cmdorctrl + t', scope: 'app' },
  ]);
  assert.equal(report.conflicts.length, 1, 'case and spacing must not hide a collision');
});

test('an accelerator with two keys, or none, is reported rather than guessed', () => {
  assert.equal(parseAccelerator('Ctrl+T+N'), null, 'two key parts is not an accelerator');
  assert.equal(parseAccelerator(''), null);
  assert.equal(parseAccelerator('Shift'), null, 'modifiers alone are not a key');
});

test('the aliases resolve to the names Electron reports, not to the words in the table', () => {
  const escape = parseAccelerator('Esc');
  assert.equal(escape?.key, 'escape');
  assert.deepEqual(press('Escape'), press('Escape'), 'sanity: the helper is deterministic');
  assert.ok(escape && matches(escape, press('Escape'), false), 'Esc must match the Escape key');

  const altLeft = parseAccelerator('Alt+Left');
  assert.equal(altLeft?.key, 'arrowleft');
  assert.ok(altLeft && matches(altLeft, press('ArrowLeft', { alt: true }), false));
});

test('Ctrl and CmdOrCtrl are different claims, and the platform decides the second one', () => {
  const literal = parseAccelerator('Ctrl+Tab');
  assert.equal(literal?.control, true);
  assert.equal(literal?.cmdOrCtrl, false, 'Ctrl means Control everywhere, including macOS');

  const portable = parseAccelerator('CmdOrCtrl+T');
  assert.equal(portable?.cmdOrCtrl, true);
  assert.equal(portable?.control, false);

  assert.ok(portable && matches(portable, press('t', { control: true }), false), 'on Windows Ctrl is the modifier');
  assert.ok(portable && matches(portable, press('t', { meta: true }), true), 'on macOS Command is');
  assert.equal(portable && matches(portable, press('t', { meta: true }), false), false, 'Command is not Ctrl on Windows');
});

test('a key does not fire when an extra modifier is held', () => {
  const ctrlT = parseAccelerator('CmdOrCtrl+T');
  assert.ok(ctrlT);

  assert.equal(matches(ctrlT, press('t', { control: true, shift: true }), false), false, 'Ctrl+T must not fire on Ctrl+Shift+T');
  assert.equal(matches(ctrlT, press('t', { control: true, alt: true }), false), false, 'Ctrl+T must not fire on Ctrl+Alt+T');
  assert.ok(matches(ctrlT, press('t', { control: true }), false), 'and it must still fire on its own key');
});

test('a bare key does not fire while a modifier is held', () => {
  // Esc stops loading, and Escape is also how dialogs close: the two must not both fire.
  const escape = parseAccelerator('Esc');
  assert.ok(escape);

  assert.equal(matches(escape, press('Escape', { control: true }), false), false, 'Ctrl+Esc is not Esc');
  assert.equal(matches(escape, press('Escape', { shift: true }), false), false, 'Shift+Esc is not Esc');
  assert.ok(matches(escape, press('Escape'), false));
});

test('matching is case-insensitive in the key, and strict about everything else', () => {
  const ctrlT = parseAccelerator('CmdOrCtrl+T');
  assert.ok(ctrlT);
  assert.ok(matches(ctrlT, press('T', { control: true }), false), 'a shifted capital is still the same physical key');
  assert.equal(matches(ctrlT, press('y', { control: true }), false), false);
});

/**
 * The modifier rule used to be "the ones this accelerator names must be down". That reads correct and
 * is not: it lets an unnamed modifier ride along, so Ctrl+Win+T opened a tab. The implementation now
 * compares control and meta for equality; these four readings are the ones that changed, kept as
 * assertions so a future simplification back to "must be present" fails here first.
 */
test('control and meta are compared for equality, not for presence', () => {
  const ctrlT = parseAccelerator('CmdOrCtrl+T');
  assert.ok(ctrlT);

  // Windows: CmdOrCtrl is Control, so Meta must be up.
  assert.equal(matches(ctrlT, press('t', { control: true, meta: true }), false), false, 'Ctrl+Win+T is not Ctrl+T');
  assert.ok(matches(ctrlT, press('t', { control: true }), false));

  // macOS: CmdOrCtrl is Command, so Control must be up.
  assert.equal(matches(ctrlT, press('t', { meta: true, control: true }), true), false, 'Cmd+Ctrl+T is not Cmd+T');
  assert.ok(matches(ctrlT, press('t', { meta: true }), true));
});
