/**
 * @kind regression
 *
 * The replay executor turns recorded steps into act calls, and stops at the first step that does not
 * take. Each test names the injected change that makes it red (C1-C4 of #71).
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { SECRET_PLACEHOLDER, type RecordedStep, type StepTarget } from '../src/main/skill-recorder.js'
import {
  needsSecret,
  replaySkill,
  stopReason,
  toActRequest,
  type ReplayActRequest,
  type ReplayHost,
  type ReplayOutcome
} from '../src/main/interaction/skill-replay.js'

const target = (label: string): StepTarget => ({ tag: 'button', label })

const ok = (effect: ReplayOutcome['effect'] = 'changed'): ReplayOutcome => ({
  effect,
  delivery: 'applied',
  controlState: 'verified'
})

interface Recorder {
  readonly host: ReplayHost
  readonly calls: ReplayActRequest[]
  readonly navigations: string[]
  readonly secretsAsked: number[]
}

const host = (answers: {
  act: (request: ReplayActRequest, index: number) => ReplayOutcome
  navigate?: (url: string) => string | null
  secret?: (index: number) => string | null
}): Recorder => {
  const calls: ReplayActRequest[] = []
  const navigations: string[] = []
  const secretsAsked: number[] = []
  return {
    calls,
    navigations,
    secretsAsked,
    host: {
      async act(request) {
        calls.push(request)
        return answers.act(request, calls.length)
      },
      async navigate(url) {
        navigations.push(url)
        return { url: answers.navigate === undefined ? url : answers.navigate(url) }
      },
      async askSecret(step) {
        secretsAsked.push(step.index)
        return answers.secret === undefined ? 'from-the-person' : answers.secret(step.index)
      }
    }
  }
}

// C1: two steps run in order and each gets a receipt.
// Injection: skip the `go` step's navigate call => navigations is empty.
test('C1: go + click replays in order, one receipt per step', async () => {
  const steps: RecordedStep[] = [
    { action: 'go', url: 'https://example.test/form' },
    { action: 'click', target: target('Save') }
  ]
  const rec = host({ act: () => ok('changed') })

  const result = await replaySkill(steps, rec.host)

  assert.equal(result.ok, true)
  assert.deepEqual(rec.navigations, ['https://example.test/form'])
  assert.equal(rec.calls.length, 1)
  assert.equal(rec.calls[0]?.action, 'click')
  assert.deepEqual(
    result.receipts.map((one) => [one.index, one.action, one.ok]),
    [
      [1, 'go', true],
      [2, 'click', true]
    ]
  )
})

// C4: a receipt carries the outcome, not a boolean.
// Injection: emit `{ ok }` without `outcome` => the deepEqual below fails.
test('C4: every act receipt carries effect, delivery and controlState', async () => {
  const steps: RecordedStep[] = [{ action: 'click', target: target('Save') }]
  const rec = host({ act: () => ({ effect: 'changed', delivery: 'received', controlState: 'verified' }) })

  const result = await replaySkill(steps, rec.host)
  const first = result.receipts[0]

  assert.ok(first?.outcome)
  assert.deepEqual(first?.outcome, { effect: 'changed', delivery: 'received', controlState: 'verified' })
})

// C2: the first step that does not take stops the replay, and the later step never runs.
// Injection: change `return { ok: false... }` into `continue` => the third step is called.
test('C2: a failed step stops the replay and names itself; the next step does not run', async () => {
  const steps: RecordedStep[] = [
    { action: 'go', url: 'https://example.test/' },
    { action: 'click', target: target('Next') },
    { action: 'click', target: target('Pay') }
  ]
  const rec = host({
    act: (_request, index) => (index === 1 ? { ...ok('none') } : ok('changed'))
  })

  const result = await replaySkill(steps, rec.host)

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.stoppedAt, 2)
  assert.match(result.reason, /step 2 \(click\)/)
  assert.match(result.reason, /none/)
  assert.equal(rec.calls.length, 1, 'the third step must not have run')
  assert.equal(result.receipts.length, 2)
  assert.equal(result.receipts[1]?.ok, false)
})

// The three ways a step can fail after it was dispatched are three sentences, because they need three
// different fixes. Injection: make any of them return a shared string => the match fails.
test('the three post-dispatch failures read differently', () => {
  assert.match(stopReason(ok('none')) ?? '', /did not react/)
  assert.match(stopReason(ok('unknown')) ?? '', /could not be read/)
  assert.match(
    stopReason({ effect: 'changed', delivery: 'applied', controlState: 'unverified' }) ?? '',
    /did not land/
  )
  assert.match(
    stopReason({ effect: 'changed', delivery: 'applied', controlState: 'verified', settled: false }) ?? '',
    /still loading/
  )
  assert.equal(stopReason(ok('changed')), null)
  assert.equal(stopReason(ok('navigated')), null)
})

// C3: the placeholder is never typed. Injection: pass `step.value` through unchanged => the recorded
// value below reaches act and this test fails on the placeholder.
test('C3: a secret step asks the person and types their answer, never the placeholder', async () => {
  const steps: RecordedStep[] = [
    { action: 'fill', target: { tag: 'input', name: 'password' }, value: SECRET_PLACEHOLDER }
  ]
  const rec = host({ act: () => ok(), secret: () => 'hunter2-from-person' })

  const result = await replaySkill(steps, rec.host)

  assert.equal(result.ok, true)
  assert.deepEqual(rec.secretsAsked, [1])
  const sent = rec.calls[0]
  assert.equal(sent?.action, 'fill')
  assert.equal(sent?.action === 'fill' ? sent.value : null, 'hunter2-from-person')
  assert.notEqual(sent?.action === 'fill' ? sent.value : null, SECRET_PLACEHOLDER)
})

// Declining stops the replay, and still nothing is typed.
// Injection: fall back to the placeholder when the answer is null => act is called with `[[secret]]`.
test('C3: declining to provide the secret stops before any act call', async () => {
  const steps: RecordedStep[] = [
    { action: 'fill', target: { tag: 'input', name: 'password' }, value: SECRET_PLACEHOLDER },
    { action: 'click', target: target('Sign in') }
  ]
  const rec = host({ act: () => ok(), secret: () => null })

  const result = await replaySkill(steps, rec.host)

  assert.equal(result.ok, false)
  if (result.ok) return
  assert.equal(result.stoppedAt, 1)
  assert.match(result.reason, /secret/)
  assert.equal(rec.calls.length, 0, 'no act call may happen without the value')
})

test('a placeholder that reaches toActRequest unresolved stays recognisable, never a literal guess', () => {
  const request = toActRequest({
    action: 'fill',
    target: { tag: 'input', name: 'password' },
    value: SECRET_PLACEHOLDER
  })
  assert.equal(request.action === 'fill' ? request.value : '', SECRET_PLACEHOLDER)
})

test('needsSecret is true only for a fill step holding the placeholder', () => {
  assert.equal(
    needsSecret({ action: 'fill', target: target('x'), value: SECRET_PLACEHOLDER }),
    true
  )
  assert.equal(needsSecret({ action: 'fill', target: target('x'), value: 'plain' }), false)
  assert.equal(needsSecret({ action: 'click', target: target('x') }), false)
})

test('the recorded actions map to the act calls the contract names', () => {
  const cases: Array<[RecordedStep, string]> = [
    [{ action: 'go', url: 'https://example.test/' }, 'navigate'],
    [{ action: 'click', target: target('a') }, 'click'],
    [{ action: 'enter', target: target('b') }, 'press'],
    [{ action: 'submit', target: target('c') }, 'click'],
    [{ action: 'select', target: target('d'), option: 'two' }, 'select'],
    [{ action: 'check', target: target('e'), checked: true }, 'check']
  ]
  for (const [step, expected] of cases) {
    assert.equal(toActRequest(step).action, expected, `${step.action} should become ${expected}`)
  }
})

test('a submit step is marked as needing approval, so the caller can say so before act refuses', () => {
  const request = toActRequest({ action: 'submit', target: target('Pay') })
  assert.equal(request.action, 'click')
  assert.equal(request.action === 'click' ? request.requiresApproval : undefined, true)
})
