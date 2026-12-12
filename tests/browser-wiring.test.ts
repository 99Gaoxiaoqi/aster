import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

/**
 * @kind regression
 *
 * `BrowserManager` takes its sinks positionally, and two of them are `(card) => …` and `(entry) => …`.
 * They were passed in the wrong order: every navigation arrived in the renderer as a permission event
 * whose "card" had `kind: 'navigate'`, which rendered a card with no action and no summary, while real
 * permission cards were written to the activity log instead of being shown.
 *
 * The check is on the call site because the alternative needs a window. It asserts that the permission
 * broadcast appears before the activity append, and that the pinned-url thunk is last - the order the
 * constructor declares.
 */
const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''

test('the browser manager receives permission, activity and pins in that order', () => {
  const source = readFileSync(path.join(REPO_ROOT, 'src/main/window/create.ts'), 'utf8')
  const start = source.indexOf('new deps.BrowserManager(')
  assert.ok(start >= 0, 'the BrowserManager construction moved; update this check')
  const block = source.slice(start, source.indexOf('\n  )', start))
  const permission = block.indexOf("deps.sendTo(context, { type: 'permission', card })")
  const activity = block.indexOf('deps.activity()?.append(entry)')
  const pins = block.indexOf('deps.spaces()?.state().pins')
  assert.ok(permission > 0, 'the permission sink is not wired')
  assert.ok(activity > 0, 'the activity sink is not wired')
  assert.ok(pins > 0, 'the pinned-url thunk is not wired')
  assert.ok(permission < activity, 'activity is being passed where the permission sink belongs')
  assert.ok(activity < pins, 'pins is being passed where the activity sink belongs')
})
