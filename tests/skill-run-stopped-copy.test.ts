/**
 * @kind contract
 *
 * A stopped run is worded by why it stopped. The card said one thing for every stop, so a run whose skill
 * was deleted - which nobody cancelled - read as "cancelled", and the case where the stop was only
 * requested read the same as the case where it was confirmed. Three situations, three sentences.
 *
 * Two of those three being written the same is invisible at runtime: both render, both look finished. Only
 * a sideways comparison catches it, so the comparison is the test. The length limit exists because the
 * sentence sits in the run card's header chip, which is one line next to the skill name.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { openSkillRun, reduceSkillRun } from '../src/shared/skill-run.js'
import { en, zhCN } from '../src/renderer/src/messages.js'
import { stoppedCopyKey, type StoppedCopyKey } from '../src/renderer/src/stopped-copy.js'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const RENDERER = path.join(REPO_ROOT, 'src/renderer/src')

/** One line in the card's header, beside the skill name. 40 leaves room for 「正在停止…」-sized chips. */
const MAX_CHARS = 40

const KEYS: StoppedCopyKey[] = ['runStopped.user', 'runStopped.skillRemoved', 'runStopped.skillRemovedRequested']

const sentence = (catalog: Record<string, string>, key: StoppedCopyKey): string => {
  const text = catalog[key]
  assert.ok(text !== undefined, `${key} is missing from the catalog; a missing key renders a bug marker`)
  assert.ok(text.trim() !== '', `${key} is blank; a blank chip renders nothing at all`)
  return text
}

test('every stopped sentence exists in both languages, and every one fits the header chip', () => {
  for (const key of KEYS) {
    for (const [name, catalog] of [
      ['zh-CN', zhCN as Record<string, string>],
      ['en', en as Record<string, string>]
    ] as const) {
      const text = sentence(catalog, key)
      assert.ok(text.length <= MAX_CHARS, `${name} ${key} is ${text.length} chars, over ${MAX_CHARS}: ${text}`)
    }
  }
})

test('the three stopped sentences are different from each other, in each language', () => {
  for (const [name, catalog] of [
    ['zh-CN', zhCN as Record<string, string>],
    ['en', en as Record<string, string>]
  ] as const) {
    const texts = KEYS.map((key) => sentence(catalog, key))
    assert.equal(new Set(texts).size, texts.length, `${name} repeats a sentence: ${texts.join(' | ')}`)
  }
})

test('the reason picks the sentence, and a plain stop stays the plain one', () => {
  assert.equal(stoppedCopyKey(undefined), 'runStopped.user')
  assert.equal(stoppedCopyKey(null), 'runStopped.user')
  // The agent records a plain stop as `user` (#11), so the two spellings of "the person stopped it" have to
  // land on the same sentence - and on a different one from the two removal cases.
  assert.equal(stoppedCopyKey('user'), 'runStopped.user')
  assert.equal(stoppedCopyKey('skill-removed'), 'runStopped.skillRemoved')
  assert.equal(stoppedCopyKey('skill-removed-requested'), 'runStopped.skillRemovedRequested')
  // The record disagreed with the run's status, but the skill is gone and nothing is running: the
  // removal sentence is the true one. The anomaly is counted in `state.runStopReason`, not shown here.
  assert.equal(stoppedCopyKey('skill-removed-inconsistent'), 'runStopped.skillRemoved')
})

test('the reason is captured when the run ends, so the card cannot reword itself later', () => {
  const started = reduceSkillRun(openSkillRun({ name: 'Digest' }), { type: 'start', startIndex: 0 })
  const stopped = reduceSkillRun(started, { type: 'stopped', reason: 'skill-removed-requested' })
  assert.equal(stopped.phase, 'cancelled')
  assert.equal(stopped.stopReason, 'skill-removed-requested')
  // A second `stopped` (a later idle push) must not rewrite the ending, and neither must a fresh card.
  assert.equal(reduceSkillRun(stopped, { type: 'stopped' }).stopReason, 'skill-removed-requested')
  assert.equal(openSkillRun({ name: 'Digest' }).stopReason, null)
  const plain = reduceSkillRun(started, { type: 'stopped' })
  assert.equal(plain.stopReason, null, 'a stop with no reason must not inherit the previous run’s')
})

test('the card words the chip and the body through this module, and the panel ends runs through runEnd', () => {
  const card = readFileSync(path.join(RENDERER, 'skill-run-card.tsx'), 'utf8')
  assert.ok(card.includes('stoppedCopyKey('), 'the card does not call stoppedCopyKey; the chip is hardcoded again')
  assert.ok(card.includes('stoppedBodyKey('), 'the card does not ask for the body key; the body is hardcoded again')
  assert.ok(
    !/['"]runStopped\./.test(card),
    'the card names a stopped key itself; that is the second copy of the mapping this module exists to remove'
  )
  assert.ok(
    !/stopReason\s*===/.test(card),
    'the card tests the reason inline; every reason-to-copy decision belongs in stopped-copy.ts'
  )
  const panel = readFileSync(path.join(RENDERER, 'agent-panel.tsx'), 'utf8')
  assert.ok(
    panel.includes('runEnd(current, agent)'),
    'the panel does not ask runEnd how the run ended; the answer is being decided by push order again'
  )
  assert.ok(
    panel.includes("dispatchRun({ type: 'stopped', reason: end.reason })"),
    'the panel drops the reason runEnd decided on; the card would always say the plain sentence'
  )
  // `runEnd` reads the reason, so the effect must be subscribed to it: without it the push that carries
  // the reason never re-runs the effect, which is exactly how the first reading of A/D stayed "done".
  assert.ok(
    /\}, \[agent\.status, agent\.messages, agent\.error, agent\.runStopReason\]\)/.test(panel),
    'agent.runStopReason is read in the effect but is not a dependency'
  )
})
