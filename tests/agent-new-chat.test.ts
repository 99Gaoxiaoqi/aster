/**
 * @kind regression
 *
 * One click starts a new conversation, and an empty conversation cannot be started again.
 *
 * Before this, the only way was 会话 → 新建 inside the dialog, which is "switch history" doing two jobs.
 * The ✎ in the title bar is the one-click path; the dialog keeps its own button for the same reason a
 * menu keeps a command after a toolbar gains one.
 *
 * Pinned here: the button exists with a name a screen reader can read, it is disabled with an explicit
 * reason on a run and on an empty conversation, it goes through the same chat-change helper as the
 * dialog (so a new command cannot answer into one view and not the other), and both strings exist in
 * both languages. The click itself is a window reading and belongs to the tester.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const root = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const panel = readFileSync(join(root, 'src/renderer/src/agent-panel.tsx'), 'utf8')
// The panel was split on 2026-12-12: the chat list and its dialog moved to agent-chat-list.tsx, and the
// shared refresh went with them (it is used by the dialog *and* by the title bar, so it lives in neither).
// These assertions are about "one copy, two callers", not about which file holds it - so they read both.
const chatList = readFileSync(join(root, 'src/renderer/src/agent-chat-list.tsx'), 'utf8')
const panelAndChatList = `${panel}
${chatList}`
const messages = readFileSync(join(root, 'src/renderer/src/messages.ts'), 'utf8')

test('the title bar has a one-click new conversation, named for a screen reader', () => {
  assert.match(panel, /aria-label=\{t\('agent\.newChat'\)\}/)
  assert.match(panel, /title=\{t\('agent\.newChat'\)\}/)
  assert.match(panel, /window\.aster\.agent\s*\n?\s*\.chatNew\(\)/, 'the button does not start a conversation')
})

test('it is disabled with a reason only on an empty conversation (a running chat keeps going in the background)', () => {
  const reason = /const hasConversation = agent\.messages\.length > 0\s*\n\s*const newChatEmpty = !hasConversation\s*\n\s*const newChatReason = newChatEmpty\s*\n\s*\? t\('agent\.newChatEmpty'\)\s*\n\s*: undefined/
  assert.match(panel, reason, 'the empty-conversation disabled case is not the one the card asks for')
  assert.doesNotMatch(panel, /const newChatReason =[^?]*agent\.status === 'running'/, 'a running reply must not lock the new-chat button')
  assert.match(panel, /data-disabled-reason=\{newChatReason\}/, 'the reason is computed but never put on the control')
  assert.match(panel, /disabled=\{newChatDisabled\}/, 'the control is not actually disabled')
})

test('the new conversation goes through the same change helper as the dialog', () => {
  assert.match(panel, /import \{[^}]*applyChatChange[^}]*\} from '\.\/agent-chat-list'/, 'the panel no longer imports the shared refresh')
  const definitions = panelAndChatList.match(/const applyChatChange =/g) ?? []
  assert.equal(definitions.length, 1, 'a second copy of the chat state refresh has appeared')
  const uses = panelAndChatList.match(/applyChatChange\(\{ setAgent, setChats \}/g) ?? []
  assert.equal(uses.length, 2, 'the title bar and the dialog no longer share one refresh')
})

test('both languages carry the two new strings', () => {
  for (const key of ['agent.newChat', 'agent.newChatEmpty']) {
    const hits = messages.match(new RegExp(`'${key}':`, 'g')) ?? []
    assert.equal(hits.length, 2, `${key} is missing from one language`)
  }
})
