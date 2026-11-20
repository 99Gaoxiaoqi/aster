/**
 * @kind detection
 *
 * The new-tab model. The assertions that matter are the negative ones: an empty block must not be produced,
 * a duplicate must not appear twice, and starters must not appear next to real data. Each of those failures
 * looks like a styling problem on screen and is really a decision made here.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { NEWTAB_FREQUENT_LIMIT, NEWTAB_RECENT_LIMIT, STARTERS, buildNewtab } from '../src/renderer/src/newtab-model.js'
import { en, zhCN } from '../src/renderer/src/messages.js'

const site = (url: string, title = '') => ({ url, title })
const freq = (url: string, visitCount: number, title = '') => ({ url, title, visitCount })

test('a fresh profile gets starters, not a blank page', () => {
  const model = buildNewtab({ closed: [], frequent: [] })
  assert.equal(model.firstRun, true)
  assert.equal(model.blocks.length, 1)
  assert.equal(model.blocks[0]?.kind, 'starters')
  assert.deepEqual(model.blocks[0]?.items, [...STARTERS])
})

test('an empty block is never produced', () => {
  // The whole point of this module: "no recent tabs" must not become a heading with nothing under it.
  const model = buildNewtab({ closed: [], frequent: [freq('https://a.example', 9, 'A')] })
  assert.deepEqual(
    model.blocks.map((block) => block.kind),
    ['frequent'],
    'no recent block, because there is nothing recent'
  )
  assert.equal(model.firstRun, false)
})

test('starters never appear next to real data', () => {
  // Filler competing with what the person actually wants is how a start page becomes an advert for itself.
  const model = buildNewtab({ closed: [site('https://a.example', 'A')], frequent: [freq('https://b.example', 3, 'B')] })
  assert.deepEqual(
    model.blocks.map((block) => block.kind),
    ['recent', 'frequent']
  )
})

test('a site that is both recent and frequent appears once, under recent', () => {
  const model = buildNewtab({
    closed: [site('https://a.example', 'A')],
    frequent: [freq('https://a.example', 12, 'A'), freq('https://b.example', 4, 'B')]
  })
  const recent = model.blocks.find((block) => block.kind === 'recent')
  const frequent = model.blocks.find((block) => block.kind === 'frequent')
  assert.deepEqual(recent?.items.map((item) => item.url), ['https://a.example'])
  assert.deepEqual(frequent?.items.map((item) => item.url), ['https://b.example'])
})

test('a row with no title reads as its address rather than as a blank line', () => {
  const model = buildNewtab({ closed: [site('https://a.example/')], frequent: [] })
  assert.equal(model.blocks[0]?.items[0]?.title, 'https://a.example/')
})

test('blank and duplicate entries are dropped, and the limits hold', () => {
  const closed = [site('  ', 'blank'), site('https://a.example', 'A'), site('https://a.example', 'A again')]
  const model = buildNewtab({ closed, frequent: [] })
  assert.deepEqual(model.blocks[0]?.items.map((item) => item.url), ['https://a.example'])

  const many = Array.from({ length: 20 }, (_, i) => site(`https://s${i}.example`, `S${i}`))
  const capped = buildNewtab({ closed: many, frequent: [] })
  assert.equal(capped.blocks[0]?.items.length, NEWTAB_RECENT_LIMIT)

  const manyFrequent = Array.from({ length: 20 }, (_, i) => freq(`https://f${i}.example`, i, `F${i}`))
  const cappedFrequent = buildNewtab({ closed: [], frequent: manyFrequent })
  assert.equal(cappedFrequent.blocks[0]?.items.length, NEWTAB_FREQUENT_LIMIT)
})

test('the order the store gave is kept, because this module does not re-rank', () => {
  // Ranking lives in history-rank; a second ordering here would be a second answer to one question.
  const model = buildNewtab({
    closed: [],
    frequent: [freq('https://first.example', 30, 'first'), freq('https://second.example', 2, 'second')]
  })
  assert.deepEqual(model.blocks[0]?.items.map((item) => item.url), ['https://first.example', 'https://second.example'])
})

test('every block names a catalog key, so nothing is written in one language here', () => {
  const model = buildNewtab({ closed: [site('https://a.example', 'A')], frequent: [] })
  for (const block of model.blocks) assert.match(block.titleKey, /^newtab\./)
})

test('a profile with nothing in it still gets content, not an empty page', () => {
  // "no data" and "no content" are different states. The page owns three destinations that work on a fresh
  // install, so the block must exist rather than being replaced by a sentence about the absence of history.
  const model = buildNewtab({ closed: [], frequent: [] })
  assert.ok(model.blocks.length >= 1, 'a fresh profile produced no blocks at all')
  assert.equal(model.blocks[0]?.kind, 'starters')
  assert.equal(model.firstRun, true)
  // An exact number, not a floor: a floor stays green the day one of them goes missing, which is the day this
  // assertion was supposed to be worth something.
  assert.equal(model.blocks[0]?.items.length, 4, 'the starters block must offer its four real destinations')
})

test('the starter rows carry keys, and every key exists in both catalogs', () => {
  // The starters used to be English titles in this module: a language decision made where no language belongs,
  // and invisible because English is what the source happens to be written in. A key that is missing from a
  // catalog renders as the marker, which is the point - but only if something checks the key exists at all.
  const model = buildNewtab({ closed: [], frequent: [] })
  const starters = model.blocks[0]?.items ?? []
  assert.equal(starters.length, STARTERS.length)
  for (const item of starters) {
    assert.ok(item.titleKey !== undefined, `${item.url} has no key, so its label cannot be translated`)
    assert.ok(zhCN[item.titleKey] !== undefined, `${item.titleKey} is missing from the Chinese catalog`)
    assert.ok(en[item.titleKey] !== undefined, `${item.titleKey} is missing from the English catalog`)
  }
})
