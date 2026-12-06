/**
 * @kind regression
 *
 * Which tabs a reply may offer to close. Offering a pinned tab breaks a promise the fixed strip makes;
 * offering one the user took over would close a tab that is no longer the agent's.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { offerTabIds, type RunTabCandidate } from '../src/shared/agent-run-tabs'
import { AgentRunTracker } from '../src/main/agent-run'

const tab = (id: number, patch: Partial<RunTabCandidate> = {}): RunTabCandidate => ({
  id,
  openedByRun: true,
  pinned: false,
  agent: true,
  ...patch
})

test('only tabs this run opened, still the agent\'s, and not pinned are offered', () => {
  assert.deepEqual(
    offerTabIds([
      tab(1),
      tab(2, { openedByRun: false }),
      tab(3, { agent: false }),
      tab(4, { pinned: true }),
      tab(5)
    ]),
    [1, 5]
  )
  assert.deepEqual(offerTabIds([]), [])
})

test('the tracker remembers what a run opened, and forgets it when the next run begins', () => {
  const tracker = new AgentRunTracker()
  tracker.begin(10)
  tracker.noteResult('open_tab', { id: 3 })
  tracker.noteResult('open_tab', { id: 4 })
  tracker.noteResult('read_tab', { id: 9 })
  assert.deepEqual(tracker.openedTabs(), [3, 4])
  tracker.finish()
  tracker.begin(20)
  assert.deepEqual(tracker.openedTabs(), [])
})

test('a failed open adds nothing: an error has no tab id', () => {
  const tracker = new AgentRunTracker()
  tracker.begin(10)
  tracker.noteResult('open_tab', null)
  tracker.noteResult('open_tab', { error: 'refused' })
  assert.deepEqual(tracker.openedTabs(), [])
})
