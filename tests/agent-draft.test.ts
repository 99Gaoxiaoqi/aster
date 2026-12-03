/**
 * @kind regression
 *
 * The composer draft survives the things that unmount the panel. The failure this prevents is
 * ordinary: type half a sentence, hide the panel to look at the page, reopen it, and find the box
 * empty. The same applies to attached images, quoted tabs, the chosen skill and the reading position.
 *
 * The storage double is a map, not localStorage: the rule under test is what is kept and what is
 * deliberately not, and a real browser store would make "images are not written to disk" impossible
 * to observe from the test.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  clearDraft,
  draftKey,
  emptyDraft,
  loadDraft,
  parseDraft,
  saveDraft,
  type DraftStorage
} from '../src/renderer/src/agent-draft'

const storage = (): DraftStorage & { readonly entries: Map<string, string> } => {
  const entries = new Map<string, string>()
  return {
    entries,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => {
      entries.set(key, value)
    }
  }
}

test('two conversations have two drafts, and a new one starts empty', () => {
  const store = storage()
  saveDraft('chat-a', { ...emptyDraft(), text: 'first' }, store)
  saveDraft('chat-b', { ...emptyDraft(), text: 'second' }, store)
  assert.equal(loadDraft('chat-a', store).text, 'first')
  assert.equal(loadDraft('chat-b', store).text, 'second')
  assert.equal(loadDraft('chat-c', store).text, '')
  assert.notEqual(draftKey('chat-a'), draftKey('chat-b'))
})

test('text, page references, skill and scroll position survive a reload', () => {
  const store = storage()
  saveDraft(
    'chat-a',
    {
      text: 'compare these',
      images: [],
      references: [{ tabId: 3, title: 'Example', url: 'https://example.com' }],
      skill: 'summarise',
      inputs: { topic: 'asteroids' },
      scrollTop: 420
    },
    store
  )

  // A reload forgets the module's memory map; parsing the stored string is exactly what comes back.
  const restored = parseDraft(store.getItem(draftKey('chat-a')))
  assert.equal(restored.text, 'compare these')
  assert.deepEqual(restored.references, [{ tabId: 3, title: 'Example', url: 'https://example.com' }])
  assert.equal(restored.skill, 'summarise')
  assert.equal(restored.scrollTop, 420)
})

test('images live in memory and are deliberately not written to storage', () => {
  const store = storage()
  const image = { id: 'i1', name: 'shot.png', mediaType: 'image/png', data: 'A'.repeat(64) }
  saveDraft('chat-a', { ...emptyDraft(), images: [image] }, store)
  assert.equal(loadDraft('chat-a', store).images.length, 1, 'within one renderer the attachment is still there')
  assert.equal(store.getItem(draftKey('chat-a'))?.includes('"images"'), false, 'bytes must not grow localStorage')
  assert.deepEqual(parseDraft(store.getItem(draftKey('chat-a'))).images, [])
})

test('a damaged draft is empty, not a crash on panel open', () => {
  assert.deepEqual(parseDraft('{ not json'), emptyDraft())
  assert.deepEqual(parseDraft(null), emptyDraft())
  assert.deepEqual(parseDraft(JSON.stringify({ text: 42, references: 'nope', scrollTop: 'x' })), emptyDraft())
})

test('a reference with no url or title is dropped instead of rendering an empty chip', () => {
  const parsed = parseDraft(
    JSON.stringify({
      text: 'x',
      references: [{ title: 'ok', url: 'https://a' }, { title: 'no url' }, { url: 'https://b' }, null],
      scrollTop: -1
    })
  )
  assert.deepEqual(parsed.references, [{ title: 'ok', url: 'https://a' }])
  assert.equal(parsed.scrollTop, 0, 'a negative position is not a page position')
})

test('clearing a draft clears memory and storage together', () => {
  const store = storage()
  saveDraft('chat-a', { ...emptyDraft(), text: 'sent already' }, store)
  clearDraft('chat-a', store)
  assert.equal(loadDraft('chat-a', store).text, '')
  assert.equal(parseDraft(store.getItem(draftKey('chat-a'))).text, '')
})
