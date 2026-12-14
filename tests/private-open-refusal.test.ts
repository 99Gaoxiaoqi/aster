/**
 * @kind regression
 *
 * Private mode is a refusal at the door - and today the door is never approached.
 *
 * The card behind this file claimed the agent could open an unreadable tab in a private window.
 * Reading the router showed that path cannot happen: every caller goes through `BrowserRouter`, whose
 * `openAgentTab` takes only regular windows and creates one when none exists. What is kept here is the
 * guard and the reason, so a future change to that routing fails loudly instead of inventing a tab that
 * no router lookup could find or close.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { openTabRefusal } from '../src/main/tab-ownership.js'

test('private mode refuses with a sentence that names the way out', () => {
  const sentence = openTabRefusal({ privateMode: true })
  assert.equal(typeof sentence, 'string')
  assert.match(sentence ?? '', /private mode/i, 'the refusal does not say why')
  assert.match(sentence ?? '', /leave private mode/i, 'the refusal does not say what the person can do')
})

test('an ordinary window is not refused', () => {
  assert.equal(openTabRefusal({ privateMode: false }), null, 'a normal window must open tabs exactly as before')
})

/**
 * An invariant, not a fix: today's router only ever hands openAgentTab a regular window, so this branch
 * cannot fire. It has to stay in front of the limits and of `createTab`, because the day routing does
 * reach a private manager, a refusal at the door is the only recoverable outcome - the router can find
 * or close tabs in regular windows only.
 */
test('openAgentTab refuses a private manager before it counts limits or creates a tab', () => {
  const root = process.env.ASTER_REPO_ROOT ?? ''
  // The three methods moved to agent-tabs.ts in #170; the ordering claim is the same one.
  const manager = readFileSync(path.join(root, 'src/main/agent-tabs.ts'), 'utf8')
  const start = manager.indexOf('async open(')
  assert.notEqual(start, -1, 'open moved; this check needs to follow it')
  const body = manager.slice(start, manager.indexOf('async navigate(', start))
  const refusal = body.indexOf('openTabRefusal({ privateMode: this.port.isPrivate() })')
  const limits = body.indexOf('decideOpenAgentTab(')
  const create = body.indexOf('this.port.open({')
  assert.notEqual(refusal, -1, 'openAgentTab no longer asks whether the window is private')
  assert.ok(limits !== -1 && refusal < limits, 'the private refusal runs after the tab limits, so a full window answers with the wrong reason')
  assert.ok(create !== -1 && refusal < create, 'a tab is created before the private refusal can answer')
})

test('closing a private tab the agent already owns still works', () => {
  const root = process.env.ASTER_REPO_ROOT ?? ''
  const manager = readFileSync(path.join(root, 'src/main/agent-tabs.ts'), 'utf8')
  const start = manager.indexOf('async close(')
  const body = manager.slice(start)
  assert.equal(body.includes('private'), false, 'closeAgentTab grew a private check; a tab already open must stay closable')
})
