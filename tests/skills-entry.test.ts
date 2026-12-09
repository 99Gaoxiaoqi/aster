/**
 * @kind regression
 *
 * The skills page had doors you had to already know about: a palette search, a Settings button, and
 * `aster://skills`. The owner's words were "apart from the tab strip there is no way in".
 *
 * Two doors are added - a sidebar footer icon and a File-menu row - and both run the existing command,
 * because `skills:open` is the one place that knows the page must be a single tab. A second copy of
 * "open or activate" would be the day two skills tabs exist.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const root = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const chrome = readFileSync(join(root, 'src/renderer/src/chrome.tsx'), 'utf8')
const menu = readFileSync(join(root, 'src/main/app-menu.ts'), 'utf8')
const messages = readFileSync(join(root, 'src/renderer/src/messages.ts'), 'utf8')

test('the sidebar footer has a named skills button that runs the shared opener', () => {
  assert.match(chrome, /aria-label=\{t\('chrome\.skills'\)\}/, 'the button has no name for a screen reader')
  assert.match(chrome, /title=\{t\('chrome\.skills'\)\}/, 'the button has no hover label')
  assert.match(chrome, /import \{ openSkillsPage \} from '\.\/open-skills-page'/, 'the footer does not use the one opener')
  assert.match(chrome, /onClick=\{\(\) => openSkillsPage\(\)\}/, 'the button does not open the page')
})

test('the footer does not grow a second way to open the page', () => {
  // `tabs.create` with the skills URL would be a copy that skips the single-instance rule.
  assert.doesNotMatch(chrome, /aster:\/\/skills/, 'the footer builds its own skills tab')
})

test('the File menu offers the same command beside the recorder', () => {
  const file = menu.slice(menu.indexOf("label: title('file')"), menu.indexOf("label: title('edit')"))
  const record = file.indexOf("row('skills:record'")
  const open = file.indexOf("row('skills:open')")
  assert.ok(record >= 0, 'the recorder row is gone')
  assert.ok(open > record, 'the skills page row is missing or not beside the recorder')
})

test('both languages name the footer button', () => {
  const hits = messages.match(/'chrome\.skills':/g) ?? []
  assert.equal(hits.length, 2, 'chrome.skills is missing from one language')
})
