/**
 * @kind behavior
 *
 * A confirmation card must be visible when it asks. It lives inside the agent dock, and until now nothing
 * opened the dock when a card arrived: the store got the card, the DOM did not, and the agent waited for
 * an answer the person could not see. "The card did not render" and "the panel it lives in was closed"
 * are different facts, and only the second one was true.
 *
 * Injection: remove `setAgentOpen(true)` from the `permission` branch of App.tsx => this test fails, and
 * the symptom comes back exactly as observed (permission state set, no element on screen).
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const ROOT = process.env.ASTER_REPO_ROOT
if (ROOT === undefined) throw new Error('the test runner must pass ASTER_REPO_ROOT')

const app = (): string => readFileSync(path.join(ROOT, 'src/renderer/src/App.tsx'), 'utf8')
const panel = (): string => readFileSync(path.join(ROOT, 'src/renderer/src/agent-panel.tsx'), 'utf8')

test('the card is rendered only inside the agent dock, so the dock has to open for it', () => {
  // The premise, asserted rather than assumed: if a card ever moves out of the dock, the rule below is
  // no longer the right one and this test should be rewritten, not silently passed.
  assert.match(panel(), /<PermissionCardView\s*\/>/, 'the card is expected to live in the agent dock')
  const source = app()
  const branch = source.slice(source.indexOf("event.type === 'permission'"))
  const end = branch.indexOf("event.type === 'window'")
  const permissionBranch = branch.slice(0, end === -1 ? 600 : end)
  assert.match(
    permissionBranch,
    /setAgentOpen\(true\)/,
    'a permission card arriving while the dock is closed would be stored and never drawn'
  )
  assert.match(permissionBranch, /setPermission\(event\.card\)/, 'the card itself still has to be stored')
})

test('a card naming no tab does not pretend a tab is waiting', () => {
  // The card branch touches the dock only. A `setPresence`/awaiting marker here would claim a tab is
  // waiting when the request named none - the same false claim the tab badges must not make.
  const source = app()
  const branch = source.slice(source.indexOf("event.type === 'permission'"))
  const permissionBranch = branch.slice(0, branch.indexOf("event.type === 'window'"))
  assert.doesNotMatch(permissionBranch, /setPresence/)
})
