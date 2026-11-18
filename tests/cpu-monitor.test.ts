/**
 * @kind regression
 *
 * The CPU hint: one notice per episode, and none for a spike.
 *
 * The state machine is the whole feature, so the tests are about transitions rather than thresholds: a single hot
 * sample alarms nobody, a sustained one alarms once, further hot samples do not repeat it, and only a sustained
 * calm re-arms it. Without the last two, the hint becomes either a flood or a one-shot that never comes back.
 *
 * Not covered: reading the metrics (`app.getAppMetrics`) and drawing the notice. The first belongs to the wiring,
 * the second to the interface layer.
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_CPU_THRESHOLDS,
  describeCpuAlarm,
  emptyCpuState,
  evaluateCpu,
  forgetCpuTab,
  type CpuState,
  type CpuThresholds
} from '../src/main/cpu-monitor';

const thresholds: CpuThresholds = { percent: 90, sustainedMs: 10_000, clearMs: 5_000 }
const T0 = 1_700_000_000_000

const run = (samples: Array<[number, number]>, state: CpuState = emptyCpuState, id = 'tab-1') => {
  let current = state
  const alarming: string[][] = []
  const recovered: string[][] = []
  for (const [offset, percent] of samples) {
    const result = evaluateCpu(current, { id, cpuPercent: percent, at: T0 + offset }, thresholds)
    current = result.state
    alarming.push([...result.alarming])
    recovered.push([...result.recovered])
  }
  return { state: current, alarming, recovered }
}

test('a single busy sample is not an alarm', () => {
  const { alarming } = run([[0, 99]])
  assert.deepEqual(alarming, [[]]);
});

test('load that persists past the window alarms exactly once', () => {
  const { alarming } = run([
    [0, 95],
    [5_000, 96],
    [10_000, 97],
    [20_000, 98]
  ])
  // First crossing at 10s raises it; the sample at 20s must not raise it again.
  assert.deepEqual(alarming, [[], [], ['tab-1'], []]);
});

test('a dip shorter than the clear window does not re-arm the notice', () => {
  const { alarming, recovered } = run([
    [0, 95],
    [10_000, 95], // alarm
    [15_000, 10], // calm begins
    [18_000, 95], // hot again before clearMs elapsed
    [30_000, 95] // still the same episode: no second alarm
  ])
  assert.deepEqual(alarming, [[], ['tab-1'], [], [], []])
  assert.deepEqual(recovered, [[], [], [], [], []])
});

test('a sustained calm reports recovery and re-arms for a second episode', () => {
  const { alarming, recovered } = run([
    [0, 95],
    [10_000, 95], // first alarm
    [15_000, 5], // calm begins
    [21_000, 5], // clears (>= 5s of calm) and re-arms
    [30_000, 95], // new episode starts
    [41_000, 95] // second alarm for the same tab
  ])
  assert.deepEqual(recovered[3], ['tab-1'])
  assert.deepEqual(alarming[5], ['tab-1'])
});

test('thresholds are configurable and the default is documented', () => {
  assert.equal(DEFAULT_CPU_THRESHOLDS.percent, 90);
  assert.equal(DEFAULT_CPU_THRESHOLDS.sustainedMs, 15_000);
  // A lower threshold alarms sooner on the same samples.
  const strict: CpuThresholds = { percent: 50, sustainedMs: 1_000, clearMs: 1_000 }
  let state = emptyCpuState
  const first = evaluateCpu(state, { id: 'tab-1', cpuPercent: 60, at: T0 }, strict)
  state = first.state
  const second = evaluateCpu(state, { id: 'tab-1', cpuPercent: 60, at: T0 + 1_000 }, strict)
  assert.deepEqual(second.alarming, ['tab-1'])
});

test('closing a tab forgets its state, so it cannot come back as a stale alarm', () => {
  const { state } = run([[0, 95], [10_000, 95]])
  assert.notEqual(state.tabs['tab-1'], undefined)
  const cleared = forgetCpuTab(state, 'tab-1')
  assert.equal(cleared.tabs['tab-1'], undefined)
  // Forgetting an unknown tab returns the same object rather than a new empty one.
  assert.equal(forgetCpuTab(cleared, 'never-seen'), cleared);
});

test('the alarm text says which tab and for how long', () => {
  const { state } = run([[0, 95], [10_000, 95]])
  assert.equal(describeCpuAlarm(['tab-1'], state, T0 + 12_000), 'tab-1 (12s)');
});
