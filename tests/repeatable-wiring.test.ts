/**
 * @kind detection
 *
 * The Repeatable tasks card's wiring: contract -> preload -> main IPC -> assembly -> settings pane,
 * and the runner reusing `scheduler.ts`'s `dueAt` rather than keeping a second timing rule.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8')

const CHANNELS = [
  'aster:repeatable:list',
  'aster:repeatable:save',
  'aster:repeatable:remove',
  'aster:repeatable:set',
  'aster:repeatable:run'
]

test('the contract declares all five repeatable channels', () => {
  const contract = read('src/shared/ipc.ts')
  for (const channel of CHANNELS) assert.ok(contract.includes(`'${channel}':`), `${channel} is not in the contract`)
})

test('the preload invokes every repeatable channel and exposes the repeatable member', () => {
  const preload = read('src/preload/index.ts')
  for (const channel of CHANNELS) {
    assert.ok(preload.includes(`invoke('${channel}'`), `${channel} is not called by the preload`)
  }
  assert.match(preload, /repeatable:\s*\{/)
})

test('main serves every repeatable channel, lazily builds the store, and starts the runner', () => {
  const handlers = read('src/main/ipc/repeatable.ts')
  for (const channel of CHANNELS) {
    assert.ok(handlers.includes(`handleIpc('${channel}'`), `${channel} has no handler`)
  }
  assert.match(handlers, /new RepeatableTaskStore\(/)
  assert.match(handlers, /new RepeatableTaskRunner\(/)
  assert.match(handlers, /setTimeout\(tick, FIRST_TICK_MS\)\.unref\(\)/)
  assert.match(handlers, /setInterval\(tick, TICK_MS\)\.unref\(\)/)
  assert.match(handlers, /agent\.prompt\(\{ text: task\.prompt \}\)/, 'Run now must send the saved prompt')
})

test('assembly registers the repeatable family without touching main/index.ts', () => {
  const assembly = read('src/main/ipc/assembly/agent.ts')
  assert.match(assembly, /registerRepeatableTasksIpc\(\{ agent: deps\.agent, userDataDir: deps\.userDataDir \}\)/)
  assert.doesNotMatch(read('src/main/index.ts'), /registerRepeatableTasksIpc/, 'index.ts is at its root ceiling')
})

test('the runner reuses scheduler.ts dueAt instead of a second timing rule', () => {
  const store = read('src/main/repeatable-tasks.ts')
  assert.match(store, /import \{ dueAt, nextOccurrenceAfter \} from '\.\/scheduler'/)
  assert.match(store, /dueAt\(\s*\{ spec: task\.schedule, lastRunAt: task\.lastRunAt, since: task\.createdAt \},/)
  assert.match(store, /lastRunAt = outcome\.skipped > 0 \? now : outcome\.runAt/, 'missed runs collapse like Scheduler.tick')
})

test('the settings pane renders the card and the view calls the real bridge with no cast', () => {
  const settings = read('src/renderer/src/settings.tsx')
  assert.match(settings, /import \{ RepeatableTasksView \} from '\.\/repeatable-tasks-view'/)
  assert.match(settings, /<RepeatableTasksView \/>/)
  const view = read('src/renderer/src/repeatable-tasks-view.tsx')
  for (const method of ['list', 'save', 'remove', 'set', 'run']) {
    assert.ok(view.includes(`window.aster.repeatable.${method}(`), `the view never calls repeatable.${method}`)
  }
  assert.match(view, /<SchedulePicker\b/, 'the schedule field no longer uses the shared picker (#261)')
  assert.match(view, /draftToSpec\(/, 'the saved schedule must come from the picker draft')
  assert.doesNotMatch(view, /parseScheduleText\(/, 'the typed sentence parser is no longer the UI')
  assert.match(view, /describeSpec\(/, 'the row label uses the shared schedule sentence')
  assert.doesNotMatch(view, /as unknown as \{ repeatable/)
})
