/**
 * @kind detection
 *
 * The recorder is connected: a navigation while recording becomes a step, stop hands the steps back, and the
 * panel reads the real session instead of a cast that was always undefined.
 *
 * The step vocabulary is already pinned in `skill-recorder.test.ts`. What was missing was a session and three
 * hops, and those are what this file checks. The one honest limit: only page loads produce steps today; clicks and
 * typing need page-side capture. A recording of page loads is saved as exactly that, not as a full replay.
 *
 * Layer 3 (start a recording, navigate, save a skill, find it in the skills list) still needs a window.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { SkillRecorderSession } from '../src/main/skill-record-session.js'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8')
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')

test('a navigation while recording becomes a step, and stop hands it back', () => {
  const session = new SkillRecorderSession()
  assert.equal(session.handle('start').recording, true)
  assert.equal(session.push({ action: 'go', url: 'https://example.com/docs' }), true)
  const stopped = session.handle('stop')
  assert.equal(stopped.recording, false)
  assert.equal(stopped.steps.length, 1)
  assert.deepEqual(stopped.steps[0], { action: 'go', url: 'https://example.com/docs' })
})

test('a step only lands while recording, and a refused step does not end the session', () => {
  const session = new SkillRecorderSession()
  assert.equal(session.push({ action: 'go', url: 'https://example.com/' }), false, 'recorded before start')
  session.start()
  assert.equal(session.push({ action: 'go', url: 'javascript:alert(1)' }), false, 'a non-http url was stored')
  assert.equal(session.push({ action: 'go', url: 'https://example.com/after' }), true, 'one bad event killed the recording')
  assert.equal(session.handle('state').steps.length, 1)
})

test('cancel clears the steps and ends the recording', () => {
  const session = new SkillRecorderSession()
  session.start()
  session.push({ action: 'go', url: 'https://example.com/' })
  const cancelled = session.handle('cancel')
  assert.equal(cancelled.recording, false)
  assert.deepEqual(cancelled.steps, [])
})

test('the panel reads the session on mount and calls the real channel for every control', () => {
  const panel = code(read('src/renderer/src/skill-recorder-panel.tsx'))
  assert.match(panel, /window\.aster\.skill\.record\(\{ op: 'state' \}\)/, 'the panel never reads the existing session')
  assert.match(panel, /window\.aster\.skill\.record\(\{ op \}\)/, 'start/stop/cancel do not reach main')
  assert.doesNotMatch(panel, /as unknown as \{ skill/, 'a cast is back: it compiles over an absent member')
  assert.match(panel, /window\.aster\.skills\.save\(/, 'the save path no longer uses the skills store')
})

test('main owns one session, the navigation sink feeds it, and the channel serves it', () => {
  const main = code(read('src/main/index.ts'))
  assert.match(main, /recorder = new SkillRecorderSession\(\)/, 'no session is constructed')
  assert.match(main, /manager\.recordingSink = /, 'the manager has no one listening to navigations')
  assert.match(main, /recorder\?\.push\(\{ action: 'go', url \}\)/, 'the sink does not turn a page load into a step')
  // The channel moved into the skills IPC family; the session itself is still constructed here.
  const family = code(read('src/main/ipc/skills.ts'))
  assert.match(family, /handle\('aster:skill:record'/, 'nothing serves the recorder channel')
  assert.match(
    code(read('src/main/browser-manager.ts')),
    /this\.recordingSink\?\.\(url\)/,
    'browser-manager never reports a navigation, so a recording would always be empty'
  )
  assert.match(read('src/preload/index.ts'), /invoke\('aster:skill:record'/, 'the preload does not expose the recorder')
  assert.match(read('src/shared/ipc.ts'), /'aster:skill:record':/, 'the contract does not declare the recorder')
})
