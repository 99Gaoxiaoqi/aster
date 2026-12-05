/**
 * @kind regression
 *
 * One turn's runner and model are decided once. `streamCompletion` awaits the skill catalog before
 * calling the engine, and a discovery answer can replace the global selection in the meantime; a
 * turn that read the global again would send the old engine a model it never advertised. The scope
 * is a snapshot, and this test pins that later mutations of the source do not reach it.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { turnScope } from '../src/agent/turn-scope'

test('a turn scope keeps the engine, model and effort that started it', () => {
  const selection = { engineId: 'direct', model: 'model-a', effort: 'high' }
  const scope = turnScope(selection, 'chat-1')
  selection.model = 'model-b'
  selection.effort = 'low'
  assert.deepEqual(scope, {
    engineId: 'direct',
    model: 'model-a',
    effort: 'high',
    conversationId: 'chat-1'
  })
})

test('no effort preference means no effort key, so the engine default applies', () => {
  assert.deepEqual(turnScope({ engineId: 'pi', model: 'm' }, 'chat-2'), {
    engineId: 'pi',
    model: 'm',
    conversationId: 'chat-2'
  })
})
