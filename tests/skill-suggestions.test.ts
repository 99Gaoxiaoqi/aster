/**
 * @kind regression
 *
 * The suggestion state machine, tested as functions of records: a second ask offers a save, a third ask
 * at one site offers it in the address bar, and a refusal is permanent. Those three sentences are the
 * feature; everything else (the wording, the icon) is a drawing.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  buildSuggestions,
  normaliseRequest,
  offerForReply,
  offerForSite,
  offerWhy,
  suggestionsView,
  emptySuggestions,
  suggestionId,
  toOffer,
  type ObservedPrompt,
  type SuggestionsFile
} from '../src/shared/skill-suggestions.js'

const NOW = Date.UTC(2026, 11, 1)
const prompt = (id: number, text: string, over: Partial<ObservedPrompt> = {}): ObservedPrompt => ({
  chatId: 'chat-1',
  messageId: `m${id}`,
  replyId: `r${id}`,
  text,
  site: 'news.example.com',
  at: NOW - id * 1000,
  ...over
})

const file = (over: Partial<SuggestionsFile> = {}): SuggestionsFile => ({ ...emptySuggestions(), ...over })

test('one ask is not an offer; the second ask is', () => {
  const once = suggestionsView(file(), [prompt(1, 'summarise the front page')], NOW)
  assert.equal(once.offers.length, 0)
  const twice = suggestionsView(file(), [prompt(1, 'summarise the front page'), prompt(2, 'Summarise the front page')], NOW)
  assert.equal(twice.offers.length, 1)
  assert.equal(twice.pending, 1)
  assert.equal(twice.offers[0]?.count, 2)
})

test('case and whitespace are not a different request', () => {
  assert.equal(normaliseRequest('  Do   THE thing '), 'do the thing')
  assert.equal(
    suggestionId('Do the thing', 'a.com'),
    suggestionId('do the thing', 'a.com')
  )
})

test('three asks at one site within the window become an address-bar offer', () => {
  const prompts = [prompt(1, 'open the report'), prompt(2, 'open the report'), prompt(3, 'open the report')]
  const view = suggestionsView(file(), prompts, NOW)
  const site = offerForSite(view, 'news.example.com')
  assert.ok(site)
  assert.equal(site?.count, 3)
  // An old fourth ask outside the window does not extend the count that matters.
  const stale = prompts.map((entry) => ({ ...entry, at: entry.at - 40 * 24 * 3600_000 }))
  assert.equal(offerForSite(suggestionsView(file(), stale, NOW), 'news.example.com'), undefined)
})

test('the reply offer belongs under the newest reply', () => {
  const prompts = [prompt(1, 'summarise it', { at: NOW - 2000 }), prompt(2, 'summarise it', { at: NOW - 1000 })]
  const view = suggestionsView(file(), prompts, NOW)
  assert.ok(offerForReply(view, 'chat-1', 'r2'))
  assert.equal(offerForReply(view, 'chat-1', 'r1'), undefined)
  assert.equal(offerForReply(view, 'other-chat', 'r2'), undefined)
})

test('a refusal is permanent, across learning passes', () => {
  const prompts = [prompt(1, 'summarise it'), prompt(2, 'summarise it')]
  const id = suggestionId('summarise it', 'news.example.com')
  const declined = file({ declined: [{ id, text: 'summarise it', at: NOW }] })
  assert.equal(buildSuggestions({ prompts, declined: declined.declined.map((d) => d.id), accepted: [], now: NOW }).length, 0)
})

test('an accepted request is not offered again either', () => {
  const prompts = [prompt(1, 'summarise it'), prompt(2, 'summarise it')]
  const id = suggestionId('summarise it', 'news.example.com')
  assert.equal(
    buildSuggestions({ prompts, declined: [], accepted: [id], now: NOW }).length,
    0
  )
})

test('chatter and empty requests are not skills', () => {
  const prompts = [prompt(1, 'ok'), prompt(2, 'ok'), prompt(3, '  '), prompt(4, '  ')]
  assert.equal(buildSuggestions({ prompts, declined: [], accepted: [], now: NOW }).length, 0)
})

test('an offer already shown in the address bar loses only the site offer, not the reply card', () => {
  const prompts = [
    prompt(1, 'open the report', { at: NOW - 3000 }),
    prompt(2, 'open the report', { at: NOW - 2000 }),
    prompt(3, 'open the report', { at: NOW - 1000 })
  ]
  const id = suggestionId('open the report', 'news.example.com')
  const view = suggestionsView(
    file({ suggestions: [{ id, text: 'open the report', site: 'news.example.com', count: 3, firstAt: NOW, lastAt: NOW, state: 'new', offeredAt: NOW }] }),
    prompts,
    NOW
  )
  assert.equal(offerForSite(view, 'news.example.com'), undefined)
  assert.ok(offerForReply(view, 'chat-1', 'r3'))
})

/**
 * The sentence above an offer states the range and the count, because "you asked six times" is a claim
 * the person cannot check while "between 25/11 and 03/12" is one they can. The two shapes that read as
 * mistakes - a range whose ends are the same day, and a site name dropped from a site offer - are pinned
 * here rather than left to the caller.
 */
test('an offer says when, how often, and where - and never a one-day range', () => {
  const day = (ms: number) => new Date(ms).toLocaleDateString('en-GB')
  const t = (key: string, params: Record<string, string | number> = {}) =>
    `${key}|${Object.entries(params).map(([k, v]) => `${k}=${v}`).join(',')}`
  const first = Date.UTC(2026, 10, 25)
  const last = Date.UTC(2026, 11, 3)

  assert.equal(
    offerWhy(t, { count: 6, firstAt: first, lastAt: last }, day),
    `skills.offer.times|count=6,from=${day(first)},to=${day(last)}`
  )
  assert.equal(
    offerWhy(t, { count: 6, firstAt: first, lastAt: last, site: 'github.com' }, day),
    `skills.offer.timesAt|count=6,from=${day(first)},to=${day(last)},site=github.com`
  )
  assert.equal(
    offerWhy(t, { count: 3, firstAt: last, lastAt: last, site: 'github.com' }, day),
    `skills.offer.timesOneDayAt|count=3,date=${day(last)},site=github.com`
  )
  assert.equal(
    offerWhy(t, { count: 3, firstAt: last, lastAt: last }, day),
    `skills.offer.timesOneDay|count=3,date=${day(last)}`
  )
})

/** The offer carries the range, so a card can state it without going back to the record. */
test('an offer built from a record keeps when the asks happened', () => {
  const record = {
    id: 'r',
    text: 'summarise the open pull requests',
    site: 'github.com',
    count: 3,
    firstAt: 1000,
    lastAt: 2000,
    state: 'new' as const
  }
  const offer = toOffer(record, 2000, [])
  assert.equal(offer.firstAt, 1000)
  assert.equal(offer.lastAt, 2000)
})
