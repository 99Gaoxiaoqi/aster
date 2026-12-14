/**
 * @kind regression
 *
 * The tab that waits on a confirmation card must stop waiting, whichever way the card ends.
 *
 * The card state (`awaiting-input`) already had a producer - `index.ts:1120` raises it when a card with
 * a tab arrives - but no matching `input:answer` on the paths where the question ends without a
 * replacement card: the person denies it, it times out, the tab closes, or the window closes with the
 * card still up. Those paths all funnel through `resolvePermission`, which is why the answer lives
 * there: one exit, one sentence, and no path can be forgotten by adding a caller.
 *
 * This is a source-window test on purpose. Fixing it in the manager would need an Electron window, a
 * renderer and a ten-minute clock; the rule itself is "the single exit answers", and that is what the
 * window checks. Injection: comment the `applyPresence` line out of `resolvePermission` => this test fails.
 * It used to say "delete", which was also red - the comment is the shape that used to stay green.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { bodyOf, codeOnly } from './support/source-window.js'

const ROOT = process.env.ASTER_REPO_ROOT
if (ROOT === undefined) throw new Error('the test runner must pass ASTER_REPO_ROOT')

const managerSource = (): string =>
  readFileSync(path.join(ROOT, 'src/main/browser-manager.ts'), 'utf8')

test('the single exit from a confirmation card answers the tab that was waiting on it', () => {
  // `codeOnly`: the header used to say "delete the line and this fails", which was true - but the ordinary
  // half-finished edit is to comment it out, and a plain `bodyOf` window keeps the text either way.
  const body = codeOnly(bodyOf(managerSource(), 'private resolvePermission(', 400))
  assert.match(
    body,
    /if \(card\.tabId !== undefined\) this\.applyPresence\(card\.tabId, 'input:answer'\)/,
    'resolvePermission must send input:answer: deny, timeout, tab close and window close all end here'
  )
})

test('a card with no tab clears no tab, and the answer is after the promise is settled', () => {
  const body = bodyOf(managerSource(), 'private resolvePermission(', 400)
  // Order matters: the pending call is resumed before the presence moves, so the agent that wakes up
  // sees the tab already back to running, not a tab that is still "waiting for you".
  assert.ok(
    body.indexOf('entry(result)') < body.indexOf("'input:answer'"),
    'the promise must settle before the presence changes'
  )
  // The guard is the difference between "nothing to clear" and a TypeError on every url-only card.
  assert.ok(body.includes('card.tabId !== undefined'), 'a url-only card has no tab to answer')
})

test('every card ending goes through that exit, not around it', () => {
  const source = managerSource()
  // Deny/allow from the card, the ten-minute timeout, and the window close all call it; a fifth path
  // added straight on the promise would skip the answer, so the test names the ways we know.
  const calls = source.match(/this\.resolvePermission\(/g)?.length ?? 0
  assert.ok(calls >= 3, `expected the known ending paths to use the one exit, found ${calls} calls`)
  // Deleting the tab withdraws its cards; that path must not settle the promise itself.
  const withdraw = bodyOf(source, 'private withdrawTabPermissions(', 100)
  assert.match(withdraw, /this\.resolvePermission\(/)
})
