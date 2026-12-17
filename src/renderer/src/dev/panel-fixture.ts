import type { AgentMessage, AgentState } from '../../../shared/types'
import type { EngineInfo } from '../../../shared/engines'
import { useShell } from '../store'

/**
 * The one string the absence check searches for.
 *
 * It is deliberately not the identifier (`__asterPanelFixture`): a minifier may rename bindings, while a
 * string literal survives. `scripts/check-fixture-absent.mjs` greps this literal in `out/`, and
 * `tests/panel-fixture-guard.test.ts` asserts the two files still agree on it.
 */
export const PANEL_FIXTURE_MARKER = 'PANEL-FIXTURE-4F1A'

const ENGINE: EngineInfo = {
  id: 'fixture',
  name: 'Fixture runner',
  state: 'ready',
  supportsImages: true,
  models: [{ id: 'fixture-1', name: 'fixture-1', effortLevels: ['low', 'high'], defaultEffort: 'low' }]
}

const at = (seconds: number): number => 1_760_000_000_000 + seconds * 1000

const user = (id: string, text: string, seconds: number): AgentMessage => ({
  id,
  role: 'user',
  text,
  startedAt: at(seconds),
  status: 'done'
})

const reply = (id: string, text: string, seconds: number, status: AgentMessage['status'] = 'done'): AgentMessage => ({
  id,
  role: 'assistant',
  text,
  startedAt: at(seconds),
  endedAt: at(seconds + 1),
  status
})

const tool = (
  id: string,
  toolName: string,
  args: unknown,
  result: unknown,
  seconds: number,
  status: NonNullable<AgentMessage['status']>
): AgentMessage => ({
  id,
  role: 'tool',
  text: '',
  toolName,
  args,
  result,
  startedAt: at(seconds),
  ...(status === 'running' ? {} : { endedAt: at(seconds + 1) }),
  status
})

/**
 * The four states the card asks for, as data.
 *
 * `satisfies AgentState` on purpose: when the store's shape grows a required field, the fixture stops
 * compiling instead of quietly producing a panel that renders half a scene.
 */
const emptyState = {
  status: 'idle',
  configured: true,
  providerLabel: 'Fixture',
  model: 'fixture-1',
  engineId: 'fixture',
  engineName: 'Fixture runner',
  engines: [ENGINE],
  messages: []
} satisfies AgentState

const messagesState = {
  status: 'idle',
  configured: true,
  providerLabel: 'Fixture',
  model: 'fixture-1',
  engineId: 'fixture',
  engineName: 'Fixture runner',
  engines: [ENGINE],
  chatId: 'fixture-chat',
  chatName: 'Fixture conversation',
  failure: {
    code: 'gateway',
    status: 503,
    endpointHost: 'relay.example',
    model: 'fixture-1',
    engineSay: `${PANEL_FIXTURE_MARKER}: the relay said the model is not in its list`
  },
  queue: [{ id: 'fixture-queued', text: 'A queued follow-up', createdAt: at(9), images: 0, references: 0, mode: 'followUp' }],
  messages: [
    user('f-user-1', 'Summarise this table, please.', 1),
    reply(
      'f-reply-1',
      ['Here is the table you pasted:', '', '| site | visits |', '| --- | --- |', '| example.com | 12 |', '', `(${PANEL_FIXTURE_MARKER})`].join(
        '\n'
      ),
      2
    ),
    tool('f-tool-1', 'observe', { tabId: 1 }, { nodes: 3 }, 3, 'done'),
    reply('f-reply-2', 'The relay answered 503 for this model.', 4, 'error'),
    {
      id: 'f-card-1',
      role: 'assistant',
      text: 'Which of these should I keep?',
      kind: 'skill-question',
      startedAt: at(5),
      endedAt: at(5),
      status: 'done'
    },
    user('f-user-2', 'Keep the first one.', 6)
  ]
} satisfies AgentState

const toolsState = {
  ...messagesState,
  messages: [
    reply('t-reply-0', 'Checking the page now.', 1),
    tool('t-tool-1', 'observe', { tabId: 1 }, undefined, 2, 'running'),
    tool('t-tool-2', 'act', { action: 'click', ref: 'r4' }, { ok: true }, 3, 'done'),
    tool('t-tool-3', 'expect', { text: 'Saved' }, { met: false }, 4, 'error'),
    reply('t-reply-1', 'Three calls, one of them failed.', 5)
  ]
} satisfies AgentState

export type PanelFixtureName = 'empty' | 'messages' | 'tools' | 'typing'

const STATE_FOR: Record<PanelFixtureName, AgentState> = {
  empty: emptyState,
  messages: messagesState,
  tools: toolsState,
  typing: messagesState
}

/**
 * Poses the panel. `typing` deliberately seeds the conversation and stops there: the draft lives in the
 * composer's own `useState`, so the scene setter cannot fill it - the capture script types into the
 * textarea, which is the state this whole card exists for (a draft *and* a card on screen at once).
 */
/**
 * A fresh copy every time.
 *
 * `setAgent` keeps the object it is given, so handing it the module-level template would make the store and
 * the fixture share one array: deleting a message in the page (the `remove-message` control) would delete it
 * from the fixture too, and the next pose would come back one message short. Measured before this line
 * existed: messages 6 -> control 5 -> next pose **5**.
 */
const pose = (name: PanelFixtureName): PanelFixtureName => {
  const store = useShell.getState()
  store.setAgent(structuredClone(STATE_FOR[name]))
  store.setAgentOpen(true)
  return name
}

/**
 * Drops one message through the store, for the positive control.
 *
 * The script cannot do this by removing a DOM node: React keeps believing the message is there, so a re-pose
 * does not bring it back and the next reading is wrong by one. This goes through the same setter the app uses.
 */
const dropMessage = (): number => {
  const store = useShell.getState()
  const messages = store.agent.messages
  if (messages.length === 0) return 0
  store.setAgent({ ...store.agent, messages: messages.slice(0, -1) })
  return messages.length - 1
}

declare global {
  interface Window {
    __asterPanelFixture?: (name: PanelFixtureName) => PanelFixtureName
    __asterPanelDropMessage?: () => number
  }
}

window.__asterPanelFixture = pose
window.__asterPanelDropMessage = dropMessage
