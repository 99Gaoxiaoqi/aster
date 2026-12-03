import assert from 'node:assert/strict';
import { test } from 'node:test';
import path from 'node:path';

import { defaultProfilePath, USER_DATA_ENV, userDataDecision } from '../src/main/user-data-override.js';

/**
 * @kind regression
 *
 * Measured on 2026-11-22: `--user-data-dir` moved Chromium's profile but not `app.getPath('userData')`, so a
 * run that was believed to be isolated wrote `Preferences`, `session.json`, `activity.db-wal`,
 * `history.jsonl` and `runtime.json` into the owner's real `%APPDATA%\aster` (mtimes 21:00:33-43).
 *
 * These tests cannot prove the entry point calls `app.setPath` - that needs a window. They prove the rule the
 * entry point has to follow, including the two cases that are easy to get wrong: a shipped app that must
 * ignore the variable, and a value whose whitespace would otherwise become part of a directory name.
 */

const dev = (env: NodeJS.ProcessEnv) => userDataDecision({ env, isPackaged: false });

test('a set variable is the path to use, in a development run', () => {
  assert.deepEqual(dev({ [USER_DATA_ENV]: 'C:\\Temp\\aster-isolated' }), {
    path: 'C:\\Temp\\aster-isolated',
    reason: 'override',
  });
});

test('a shipped app ignores the variable, because whoever starts it would choose where its data lives', () => {
  const decision = userDataDecision({
    env: { [USER_DATA_ENV]: 'C:\\Temp\\aster-isolated' },
    isPackaged: true,
  });
  assert.deepEqual(decision, { path: null, reason: 'packaged' });
});

test('a shipped app with no variable is silent, not "packaged"', () => {
  // The ordering, locked. Checking packaging first made every ordinary release launch answer `packaged`; under
  // the rule "log whenever the reason is not `unset`" that printed a line on every release start and never in
  // development - the exact noise this module exists to prevent, in the shape hardest to notice.
  assert.deepEqual(userDataDecision({ env: {}, isPackaged: true }), { path: null, reason: 'unset' });
  assert.deepEqual(userDataDecision({ env: {}, isPackaged: false }), { path: null, reason: 'unset' });
});

test('packaged is only reported when somebody actually asked for isolation', () => {
  const asked = userDataDecision({ env: { [USER_DATA_ENV]: 'C:\\x' }, isPackaged: true });
  const idle = userDataDecision({ env: {}, isPackaged: true });
  assert.notEqual(asked.reason, idle.reason);
});

test('the value used is the trimmed value, not the raw one', () => {
  // `trim() !== ''` as a *check* and then passing the raw string creates a directory whose name carries the
  // whitespace: it exists, it just is not the one anybody typed.
  assert.equal(dev({ [USER_DATA_ENV]: '  C:\\Temp\\x \r\n' }).path, 'C:\\Temp\\x');
});

test('an unset variable leaves Electron alone', () => {
  assert.deepEqual(dev({}), { path: null, reason: 'unset' });
});

test('a blank variable does not become the working directory', () => {
  // `''` would resolve to the process cwd: the run would look isolated and write into whatever folder the
  // harness started in. Refusing is the safe answer, and the reason says which case happened.
  for (const blank of ['', '   ', '\t\n']) {
    assert.deepEqual(dev({ [USER_DATA_ENV]: blank }), { path: null, reason: 'blank' });
  }
});

test('the four reasons are distinct, so one log line can say which rule applied', () => {
  const reasons = new Set([
    dev({ [USER_DATA_ENV]: 'C:\\x' }).reason,
    dev({}).reason,
    dev({ [USER_DATA_ENV]: '  ' }).reason,
    userDataDecision({ env: { [USER_DATA_ENV]: 'C:\\x' }, isPackaged: true }).reason,
  ]);
  assert.deepEqual([...reasons].sort(), ['blank', 'override', 'packaged', 'unset']);
});

test('only `unset` is silent; the other three all ask for a line', () => {
  // The logging rule this module serves: a reason that is not `unset` means somebody expected isolation and it
  // did not happen (or did). Printing those, and staying quiet for the ordinary case, is what keeps the line
  // readable.
  const silent = [dev({}).reason];
  const spoken = [
    dev({ [USER_DATA_ENV]: 'C:\\x' }).reason,
    dev({ [USER_DATA_ENV]: ' ' }).reason,
    userDataDecision({ env: { [USER_DATA_ENV]: 'C:\\x' }, isPackaged: true }).reason,
  ];
  assert.deepEqual(silent, ['unset']);
  assert.equal(spoken.includes('unset'), false);
});

test('the default profile is the product folder, not the launch shape', () => {
  const appData = path.join('C:', 'Users', 'owner', 'AppData', 'Roaming')
  assert.equal(defaultProfilePath(appData), path.join(appData, 'Aster'))
});
