import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

import { hasRecentInput, POPUP_GESTURE_MS, popupRequested, planWindowOpen } from '../src/main/window-open.js';

const ASTER_REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';

/**
 * The three ways a person meets a new page, and what each must become.
 *
 * The bug this guards was an undivided handler: every request became a background tab. A link the
 * person clicked therefore opened where they could not see it, and the click read as "nothing
 * happened". The dispositions below are the ones Chromium actually reports for those gestures.
 */

test('a target=_blank link click comes to the front', () => {
  // Chromium reports a plain click on target=_blank as foreground-tab.
  assert.deepEqual(planWindowOpen({ disposition: 'foreground-tab' }), { active: true, popup: false });
});

test('Ctrl+click and middle click stay behind the page being read', () => {
  assert.deepEqual(planWindowOpen({ disposition: 'background-tab', features: 'noopener' }), {
    active: false,
    popup: false,
  });
});

test('a script window.open with no features is a foreground tab, not a background one', () => {
  // Electron reports window.open(url) with no feature list as new-window; the person asked for it.
  assert.deepEqual(planWindowOpen({ disposition: 'new-window' }), { active: true, popup: false });
  // An empty list is the same request, not a popup.
  assert.deepEqual(planWindowOpen({ disposition: 'new-window', features: '' }), { active: true, popup: false });
});

test('an unknown or default disposition opens in front - the safe reading', () => {
  // A future Chromium value must not reproduce the original bug by being read as background.
  for (const disposition of ['default', 'other', 'foreground-tab']) {
    assert.equal(planWindowOpen({ disposition }).active, true, disposition);
  }
  assert.equal(planWindowOpen({ disposition: '', features: '' }).active, true);
});

test('a sized sign-in popup is recognised, and still opens as a tab in front', () => {
  const plan = planWindowOpen({ disposition: 'new-window', features: 'width=480,height=640' });
  assert.deepEqual(plan, { active: true, popup: true });
  // `popup` is on when given, whatever size was asked for.
  assert.equal(planWindowOpen({ disposition: 'new-window', features: 'popup,width=200' }).popup, true);
  assert.equal(planWindowOpen({ disposition: 'new-window', features: 'popup=0,width=200' }).popup, false);
});

test('Chrome\'s popup rules: no location, no menu bar, not resizable, or no scrollbars', () => {
  assert.equal(popupRequested('noopener'), true, 'a list with no location and no toolbar is a popup');
  assert.equal(popupRequested('location=yes,toolbar=yes,menubar=yes,resizable=yes,scrollbars=yes,status=yes'), false);
  assert.equal(popupRequested('location=yes,toolbar=yes,resizable=no'), true);
  assert.equal(popupRequested('location=yes,toolbar=yes,menubar=no'), true);
  assert.equal(popupRequested('location=1,toolbar=1,menubar=1,resizable=1,scrollbars=1,status=1'), false);
  assert.equal(popupRequested(''), false, 'no feature list is not a popup request');
  assert.equal(popupRequested(undefined), false);
});

test('the popup guard asks for input within the last second and a half', () => {
  assert.equal(hasRecentInput(undefined, 1_000), false, 'no input ever recorded is not a gesture');
  assert.equal(hasRecentInput(1_000, 1_000 + POPUP_GESTURE_MS), true);
  assert.equal(hasRecentInput(1_000, 1_001 + POPUP_GESTURE_MS), false, 'a timer is not a click');
});

test('the browser manager routes window opens through the plan and adopts the page\'s contents', () => {
  // A source check, because the handler needs a live window: the failure it guards against is the
  // call site returning to "deny and make a background tab", which no unit reaches.
  const source = readFileSync(path.join(ASTER_REPO_ROOT, 'src/main/browser-manager.ts'), 'utf8');
  const start = source.indexOf('wc.setWindowOpenHandler(');
  assert.ok(start >= 0, 'the window open handler moved; update this check');
  const block = source.slice(start, source.indexOf('\n    })', start));
  assert.match(block, /planWindowOpen\(details\)/, 'the disposition plan must decide front or back');
  assert.match(block, /action: 'allow'/, 'the page\'s own contents must be adopted, not thrown away by deny');
  assert.match(block, /createWindow:/, 'allow is only useful with createWindow adopting the contents');
  assert.doesNotMatch(block, /active: false[,}]/, 'the every-request-is-background rule must not come back');
  assert.match(source, /new WebContentsView\(\{ webContents: adopted \}\)/, 'createTab must build the view around adopted contents');
});
