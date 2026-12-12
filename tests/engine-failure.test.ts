/**
 * @kind detection
 *
 * Two engine failures that need different actions must not read the same.
 *
 * A `503` covered three unrelated causes at once, and the panel said `503` for all of them; the first
 * person to read one guessed the wrong cause. The reading below is the card's own negative self-proof:
 * an unknown model and an empty account must produce different sentences, and the sentence must name
 * the four things that let a person decide who has to act - model, status, host, and the engine's own
 * words.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ENGINE_SAY_LIMIT,
  classifyEngineSay,
  endpointHostOf,
  engineSayOf,
  type EngineFailure
} from '../src/shared/engine-failure.js'
import { engineFailureQuote, engineFailureSentence } from '../src/renderer/src/copy/engine-failure.js'

const failure = (over: Partial<EngineFailure> = {}): EngineFailure => ({
  code: 'model-unrecognized',
  status: 503,
  endpointHost: 'relay.example.com',
  model: 'claude-opus-4',
  engineSay: 'No available accounts for the requested model',
  ...over
})

test('the same status code reads as two different causes, and says so differently', () => {
  const model = classifyEngineSay('unrecognized_model: claude-opus-4')
  const credit = classifyEngineSay('Insufficient balance in your account')
  assert.equal(model, 'model-unrecognized')
  assert.equal(credit, 'no-credit')
  assert.notEqual(model, credit)

  // The card's negative proof: both arrive as 503, both must be 503 in the data, and the sentences
  // must still differ. Anything that flattens them back into one line fails here.
  const a = engineFailureSentence(failure({ code: model }), 'zh-CN')
  const b = engineFailureSentence(failure({ code: credit }), 'zh-CN')
  assert.notEqual(a, b, 'two causes, one sentence: the panel is answering 503 again')
  assert.match(a, /claude-opus-4/, 'the model the turn asked for is not named')
  assert.match(a, /relay\.example\.com/, 'the endpoint host is not named')
  assert.match(a, /503/, 'the status is not named')
})

test('a network failure is not blamed on the person\u2019s configuration', () => {
  const gateway = classifyEngineSay('connect ECONNREFUSED 10.0.0.1:443')
  assert.equal(gateway, 'gateway')
  const sentence = engineFailureSentence(failure({ code: gateway, status: undefined }), 'en')
  assert.match(sentence, /not a misconfiguration/)
})

test('the engine\u2019s words are kept, bounded and marked as cut', () => {
  // Relays answer with whole HTML pages; keeping all of it buries the sentence that names the cause.
  const long = `${'x'.repeat(ENGINE_SAY_LIMIT + 50)} tail`
  const say = engineSayOf(long)
  assert.ok(say.length <= ENGINE_SAY_LIMIT + 1, 'the quote is longer than the limit plus an ellipsis')
  assert.ok(say.endsWith('…'), 'a truncated quote must say it was truncated, or it reads as the whole reply')
  assert.equal(engineSayOf('  spaced\n\n  out  '), 'spaced out')
  assert.equal(engineFailureQuote(failure({ engineSay: '' })), '', 'nothing to quote must quote nothing')
})

test('the host is the host: a key in the query never reaches the panel', () => {
  assert.equal(endpointHostOf('https://relay.example.com/v1/messages?key=secret'), 'relay.example.com')
  assert.equal(endpointHostOf('not a url'), 'the configured endpoint')
})

test('both languages say the same four things', () => {
  const zh = engineFailureSentence(failure(), 'zh-CN')
  const en = engineFailureSentence(failure(), 'en')
  assert.notEqual(zh, en)
  for (const text of [zh, en]) {
    assert.match(text, /relay\.example\.com/)
    assert.match(text, /claude-opus-4/)
    assert.match(text, /503/)
  }
})
