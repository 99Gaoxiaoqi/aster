/**
 * @kind regression
 *
 * The injected selection bar's contract: the installer and the show/hide scripts agree on one global name, the
 * payload carries only the selection, a label cannot break out of the generated JavaScript, and a page whose styles
 * are stripped ends up with no bar at all.
 *
 * These are string assertions, which is unusual but correct here: the artefact that runs in the page *is* a string,
 * and every one of these properties is visible in it. What they cannot prove is that the bar looks right - that needs
 * a window, and is recorded as unverified until somebody looks.
 *
 * Not covered: the isolation world (main decides which world to evaluate in) and the IPC hop back.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  SELECTION_BAR_GLOBAL,
  selectionBarInstallScript,
  selectionBarShowScript
} from '../src/main/selection-bar-script';

test('the installer defines exactly the global the show script calls', () => {
  const install = selectionBarInstallScript();
  const show = selectionBarShowScript({ top: 10, left: 20 }, []);
  assert.ok(install.includes(`window['${SELECTION_BAR_GLOBAL}']`));
  // The contract is the name, not the implementation: if one side is renamed, this fails.
  assert.ok(show.includes(`window['${SELECTION_BAR_GLOBAL}']`));
  assert.equal(SELECTION_BAR_GLOBAL, '__asterSelectionBar');
});

test('the installer is idempotent, so a second evaluation does not double every selection', () => {
  const install = selectionBarInstallScript();
  assert.match(install, /if \(window\['__asterSelectionBar'\]\) return;/);
});

test('the scripts never touch the page beyond the selection', () => {
  for (const script of [selectionBarInstallScript(), selectionBarShowScript({ top: 0, left: 0 }, [])]) {
    // Reading page text, the title or the url would be exactly the exfiltration the design forbids.
    assert.doesNotMatch(script, /document\.body\.innerText/)
    assert.doesNotMatch(script, /document\.title/)
    assert.doesNotMatch(script, /location\.href/)
    assert.doesNotMatch(script, /console\.(log|warn|error)/)
  }
});

test('a label containing quotes cannot break out of the generated call', () => {
  const script = selectionBarShowScript({ top: 1, left: 2 }, [
    { id: 'translate', label: 'he said "hello" and \'bye\'', text: 'x' }
  ]);
  // The payload is JSON, so the quotes are escaped rather than ending the string literal.
  assert.ok(script.includes('\\"hello\\"'))
  // And evaluating the shape of the call is still valid JavaScript.
  assert.doesNotThrow(() => new Function(script))
});

test('the installer bails out when the styles cannot be applied, leaving nothing behind', () => {
  const install = selectionBarInstallScript();
  // The probe is what makes "CSP blocked the styles" produce no bar instead of a stack of unstyled words.
  assert.match(install, /getComputedStyle/)
  assert.match(install, /host\.remove\(\)/)
});

test('hide is a no-op when the installer never ran', () => {
  const hide = selectionBarShowScript(null, [])
  assert.match(hide, /if \(b\) b\.hide\(\)/)
  assert.doesNotThrow(() => new Function(hide))
});
