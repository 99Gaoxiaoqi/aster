/**
 * @kind regression
 *
 * The skills page had doors you had to already know about: a palette search, a Settings button, and
 * `aster://skills`. The owner's words were "apart from the tab strip there is no way in".
 *
 * #28 added two doors - a sidebar footer icon and a File-menu row - and #30 moved the icon up to the
 * fixed end of the sidebar toolbar, beside history. Both run the existing action, because `skills:open`
 * is the one place that knows the page must be a single tab. A second copy of "open or activate" would
 * be the day two skills tabs exist.
 *
 * The literal check below is about *building* a tab, not about importing the helper: the toolbar is
 * allowed to reach the page through `run(id)`, which is the same dispatcher the palette uses. What it may
 * not do is spell the address itself and call `tabs.create`.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const root = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const chrome = readFileSync(join(root, 'src/renderer/src/chrome.tsx'), 'utf8')
const toolbar = readFileSync(join(root, 'src/renderer/src/sidebar-toolbar.tsx'), 'utf8')
const menu = readFileSync(join(root, 'src/main/app-menu.ts'), 'utf8')
const messages = readFileSync(join(root, 'src/renderer/src/messages.ts'), 'utf8')

test('the fixed end of the sidebar toolbar opens skills, by name and by action', () => {
  // The fixed pair moved into the shared layer when the pins started being stored: main has to know
  // which ids are never pins, and the copy that goes stale is the one on the other side of the IPC.
  const shared = readFileSync(join(root, 'src/shared/toolbar.ts'), 'utf8')
  assert.match(toolbar, /aria-label=\{label\}/, 'the fixed button has no name for a screen reader')
  assert.match(shared, /labelKey: 'chrome\.skills'/, 'the skills button does not use the shared label')
  assert.match(toolbar, /onClick=\{\(\) => run\(id\)\}/, 'the fixed buttons do not run their action')
  const skills = shared.indexOf("'skills:open'")
  const history = shared.indexOf("'history:open'")
  assert.ok(skills >= 0 && history > skills, 'the fixed order is skills then history')
})

test('the toolbar does not grow a second way to open the page', () => {
  // `tabs.create` with the skills address would be a copy that skips the single-instance rule.
  assert.doesNotMatch(toolbar, /aster:\/\/skills/, 'the toolbar builds its own skills tab')
  assert.doesNotMatch(chrome, /aster:\/\/skills/, 'the footer builds its own skills tab')
})

test('the footer no longer carries the two buttons that moved up', () => {
  assert.doesNotMatch(chrome, /t\('chrome\.skills'\)/, 'the footer still has a skills button')
  assert.doesNotMatch(chrome, /t\('chrome\.history'\)/, 'the footer still has a history button')
})

test('the File menu offers the same command beside the recorder', () => {
  const file = menu.slice(menu.indexOf("label: title('file')"), menu.indexOf("label: title('edit')"))
  const record = file.indexOf("row('skills:record'")
  const open = file.indexOf("row('skills:open')")
  assert.ok(record >= 0, 'the recorder row is gone')
  assert.ok(open > record, 'the skills page row is missing or not beside the recorder')
})

test('both languages name the button', () => {
  const hits = messages.match(/'chrome\.skills':/g) ?? []
  assert.equal(hits.length, 2, 'chrome.skills is missing from one language')
})
