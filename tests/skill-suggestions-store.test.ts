/**
 * @kind regression
 *
 * The ledger on disk: it reads chat files (both engines write the same record), learns after a refusal
 * that the offer must not return, and remembers that the address-bar offer was already shown.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { SkillSuggestions, promptsFromChat } from '../src/main/skill-suggestions.js'
import { suggestionId } from '../src/shared/skill-suggestions.js'

const NOW = Date.UTC(2026, 11, 1)
const chatFile = (id: string, messages: unknown[]) => JSON.stringify({ id, messages })

const writeChat = (dir: string, id: string, messages: unknown[]): void => {
  writeFileSync(join(dir, `${id}.json`), chatFile(id, messages), 'utf8')
}

const withDir = (run: (dir: string) => Promise<void>): (() => Promise<void>) => async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-suggestions-'))
  try {
    await run(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const messages = (prompt: string, site = 'news.example.com') => [
  { id: 'u1', role: 'user', text: prompt, site, startedAt: NOW - 2000 },
  { id: 'a1', role: 'assistant', text: 'done', startedAt: NOW - 1000 },
  { id: 'u2', role: 'user', text: prompt, site, startedAt: NOW - 900 },
  { id: 'a2', role: 'assistant', text: 'done again', startedAt: NOW - 800 }
]

test('a stored chat yields prompts with their reply anchors and sites', () => {
  const prompts = promptsFromChat(JSON.parse(chatFile('c1', messages('open the report'))))
  assert.equal(prompts.length, 2)
  assert.equal(prompts[0]?.replyId, 'a1')
  assert.equal(prompts[1]?.replyId, 'a2')
  assert.equal(prompts[0]?.site, 'news.example.com')
})

test('the ledger finds the second ask, and a refusal keeps it away', withDir(async (dir) => {
  writeChat(dir, 'chat-1', messages('open the report'))
  const ledger = new SkillSuggestions({
    file: join(dir, 'suggestions.json'),
    chatsDirectory: dir,
    now: () => NOW
  })
  const first = await ledger.learn()
  assert.equal(first.pending, 1)
  const id = suggestionId('open the report', 'news.example.com')
  ledger.dismiss(id)
  const again = await ledger.learn()
  assert.equal(again.pending, 0)
  // A new instance reads the refusal from disk.
  const reopened = new SkillSuggestions({ file: join(dir, 'suggestions.json'), chatsDirectory: dir, now: () => NOW })
  assert.equal((await reopened.learn()).pending, 0)
}))

test('spending the address-bar offer survives a restart', withDir(async (dir) => {
  writeChat(dir, 'chat-1', [
    { id: 'u1', role: 'user', text: 'open the report', site: 'news.example.com', startedAt: NOW - 4000 },
    { id: 'a1', role: 'assistant', text: 'one', startedAt: NOW - 3900 },
    { id: 'u2', role: 'user', text: 'open the report', site: 'news.example.com', startedAt: NOW - 3000 },
    { id: 'a2', role: 'assistant', text: 'two', startedAt: NOW - 2900 },
    { id: 'u3', role: 'user', text: 'open the report', site: 'news.example.com', startedAt: NOW - 2000 },
    { id: 'a3', role: 'assistant', text: 'three', startedAt: NOW - 1900 }
  ])
  const ledger = new SkillSuggestions({ file: join(dir, 'suggestions.json'), chatsDirectory: dir, now: () => NOW })
  const view = await ledger.learn()
  assert.ok(view.offers.some((offer) => offer.siteOffer))
  const id = view.offers.find((offer) => offer.siteOffer)?.id ?? ''
  ledger.markOffered(id)
  const reopened = new SkillSuggestions({ file: join(dir, 'suggestions.json'), chatsDirectory: dir, now: () => NOW })
  const after = await reopened.learn()
  assert.equal(after.offers.some((offer) => offer.siteOffer), false)
  // The reply card is not spent by the address-bar one.
  assert.ok(after.offers.some((offer) => offer.reply !== undefined))
}))
