/**
 * @kind contract
 *
 * A shortcut is written for the platform the person is on, from one table.
 *
 * The tab menu showed `CmdOrCtrl+W` on Windows: wrong words, and about 35px wider than `Ctrl+W` in a menu whose
 * label column is what gives way. The palette had its own `replace('CmdOrCtrl', 'Ctrl')`, so the same action
 * read one way in the menu and another in the palette - and on a Mac the palette was wrong too.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { acceleratorText, currentAcceleratorPlatform } from '../src/shared/accelerator.js'
import { ACTIONS } from '../src/shared/actions.js'

test('a Windows reader sees Ctrl, and never the string the main process matches on', () => {
  assert.equal(acceleratorText('CmdOrCtrl+Shift+T', 'other'), 'Ctrl+Shift+T')
  assert.equal(acceleratorText('CmdOrCtrl+W', 'other'), 'Ctrl+W')
  assert.equal(acceleratorText('Alt+F4', 'other'), 'Alt+F4')
})

test('a macOS reader sees the symbols a Mac menu uses, without plus signs', () => {
  assert.equal(acceleratorText('CmdOrCtrl+Shift+.', 'mac'), '⌘⇧.')
  assert.equal(acceleratorText('CmdOrCtrl+W', 'mac'), '⌘W')
  assert.equal(acceleratorText('Ctrl+Tab', 'mac'), '⌃Tab')
})

test('no action in the table renders as an Electron token on either platform', () => {
  for (const action of ACTIONS) {
    for (const platform of ['mac', 'other'] as const) {
      const text = acceleratorText(action.accelerator, platform)
      assert.ok(
        text === null || !/CmdOrCtrl/.test(text),
        `${action.id} still renders "${text}" on ${platform}: the table maps modifiers, not surface by surface`
      )
    }
  }
})

test('an action with no key renders as nothing rather than as an empty chip', () => {
  assert.equal(acceleratorText(null, 'other'), null)
  assert.equal(acceleratorText('', 'mac'), null)
})

test('the platform default is one answer, whatever it is', () => {
  // Not asserting which platform this machine is: the point is that the default comes from one place, so the
  // two surfaces cannot disagree. A test that hardcoded "Windows" would fail on the next Mac run for no reason.
  const platform = currentAcceleratorPlatform()
  assert.ok(platform === 'mac' || platform === 'other')
  assert.equal(acceleratorText('CmdOrCtrl+L'), acceleratorText('CmdOrCtrl+L', platform))
})
