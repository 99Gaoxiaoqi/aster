/**
 * @kind regression
 *
 * The panel's side of "an empty recording is not saved". The guard in `canSave` is right, but a guard
 * that returns in silence is the failure Aster_test hit in a window: the save button stayed enabled,
 * pressing it did nothing, and no sentence appeared - the file was protected and the person was not
 * told why.
 *
 * The component needs React to render, so this checks the two call sites that carry the behaviour, the
 * same shape the wiring tests use: a bare `return` in the guard, or a button enabled at zero steps,
 * fails here.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const panel = (): string => readFileSync(path.join(REPO_ROOT, 'src/renderer/src/skill-recorder-panel.tsx'), 'utf8')

test('the save guard says why it refused instead of returning in silence', () => {
  const source = panel()
  const at = source.indexOf('const save = (): void => {')
  assert.ok(at > 0, 'the save handler moved; update this check')
  const body = source.slice(at, source.indexOf('\n  }', at))
  const guard = body.slice(body.indexOf('if (!canSave(state)'), body.indexOf('setState({ status: \'saving\''))
  assert.ok(guard.includes('setNotice('), 'a refused save has to leave a sentence behind')
  assert.ok(guard.includes('skill.nothingToSave'), 'with no steps, the sentence says nothing was recorded')
  assert.ok(!/if \(!canSave\(state\)[^)]*\)\s*return/.test(body), 'a bare return is the silent version of this guard')
})

test('the save button is disabled at zero steps, with the reason on it', () => {
  const source = panel()
  assert.ok(
    source.includes('disabled={pending || name.trim() === \'\' || state.count === 0}'),
    'a button that can be pressed at zero steps promises a save that cannot happen'
  )
  assert.ok(
    source.includes("state.count === 0 ? t('skill.nothingToSave')"),
    'the disabled reason has to name the real cause, not fall through to "name required"'
  )
})
