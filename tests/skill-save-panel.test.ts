/**
 * @kind regression
 *
 * What the panel tells a person when it will not save. Aster_test pressed save with a recording that had
 * no steps and nothing happened: no file, no sentence, an enabled-looking button. The file was protected
 * and the person was left to guess.
 *
 * The reason is a value (`saveBlocker`) rather than a branch inside the component, so the sentence can be
 * asserted here by name instead of relying on someone having once seen it on screen. The component's two
 * call sites are checked as sources, because rendering it needs React - the same shape the wiring tests use.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { IDLE, saveBlocker } from '../src/renderer/src/skill-recording'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const panel = (): string => readFileSync(path.join(REPO_ROOT, 'src/renderer/src/skill-recorder-panel.tsx'), 'utf8')

test('a recording with no steps is refused for that reason, not for the name', () => {
  // The name is empty too, and that is the point: the person can type a name, but cannot make the missing
  // steps come back by typing, so the sentence names the thing they cannot fix.
  assert.equal(saveBlocker({ status: 'review', count: 0 }, ''), 'skill.nothingToSave')
  assert.equal(saveBlocker({ status: 'review', count: 0 }, 'demo'), 'skill.nothingToSave')
})

test('a named step list is savable, and an unnamed one asks for the name', () => {
  assert.equal(saveBlocker({ status: 'review', count: 1 }, 'demo'), null)
  assert.equal(saveBlocker({ status: 'review', count: 1 }, ''), 'skill.nameRequired')
  assert.equal(saveBlocker({ status: 'review', count: 1 }, '   '), 'skill.nameRequired')
})

test('a recording that is still running, or not started, is not in a savable state', () => {
  assert.equal(saveBlocker({ status: 'recording', count: 3 }, 'demo'), 'skill.nothingToSave')
  assert.equal(saveBlocker(IDLE, 'demo'), 'skill.nothingToSave')
  assert.equal(saveBlocker({ status: 'saving', count: 3 }, 'demo'), 'skill.nothingToSave')
})

test('the button is disabled by the same value that explains it', () => {
  const source = panel()
  assert.ok(
    source.includes('disabled={pending || blocker !== null}'),
    'a button that can be pressed at zero steps promises a save that cannot happen'
  )
  assert.ok(
    source.includes('data-disabled-reason={blocker === null ? undefined : t(blocker)}'),
    'the disabled reason has to come from the same value, not a second condition that can drift'
  )
})

test('a refused save leaves a sentence behind, not a bare return', () => {
  const source = panel()
  const at = source.indexOf('const save = (): void => {')
  assert.ok(at > 0, 'the save handler moved; update this check')
  const body = source.slice(at, source.indexOf('\n  }', at))
  assert.ok(body.includes('setNotice(t(blocker))'), 'a refused save has to say why')
  assert.ok(!/blocker !== null\s*\)\s*return/.test(body), 'returning without a notice is the silent version')
})
