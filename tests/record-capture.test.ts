/**
 * @kind regression
 *
 * The two halves of page capture, tested where each can be:
 *
 *   - the relay is ordinary code, so it is driven with a fake `window` and a fake `ipcRenderer`;
 *   - the capture script is a **string** that runs in the page, so it is asserted as a string - the
 *     artefact under test really is that text, and the properties below are all visible in it.
 *
 * What these cannot prove: that a real page's click arrives with a useful label. That needs a window
 * and a person pressing something, and it is recorded as unverified until somebody does.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { RECORD_MESSAGE_SOURCE, RECORD_STEP_CHANNEL } from '../src/shared/record-protocol.js'
import { installRecordRelay } from '../src/preload/page-recorder.js'
import { recordInstallScript } from '../src/main/record-script.js'

const relay = () => {
  const sent: Array<{ channel: string; payload: unknown }> = []
  let listener: ((event: { data: unknown }) => void) | null = null
  installRecordRelay({
    ipc: { send: (channel, payload) => sent.push({ channel, payload }) },
    window: {
      addEventListener: (type, next) => {
        assert.equal(type, 'message')
        listener = next
      }
    }
  })
  assert.ok(listener !== null, 'the relay has to listen for messages')
  return { sent, post: (data: unknown) => listener?.({ data }) }
}

test('a recorded step is forwarded on the one channel, unchanged', () => {
  const { sent, post } = relay()
  const step = { action: 'click', target: { tag: 'button', label: 'Save' } }
  post({ source: RECORD_MESSAGE_SOURCE, step })
  assert.deepEqual(sent, [{ channel: RECORD_STEP_CHANNEL, payload: step }])
})

test('the page\'s other messages cost one comparison and nothing else', () => {
  const { sent, post } = relay()
  post({ source: 'some-extension', step: { action: 'click' } })
  post({ hello: 'world' })
  post(null)
  assert.deepEqual(sent, [])
})

test('the page script reports our actions, and only trusted events', () => {
  const script = recordInstallScript()
  for (const action of ['click', 'fill', 'select', 'check', 'enter', 'submit']) {
    assert.ok(script.includes(`action: '${action}'`), `the page half should be able to report a ${action}`)
  }
  assert.ok(script.includes('isTrusted'), 'a synthesised event must not become a recorded step')
  assert.ok(script.includes(`'${RECORD_MESSAGE_SOURCE}'`), 'the marker it posts is the one the relay reads')
  assert.ok(script.includes('true)'), 'the listeners are capture phase: a page that stops propagation cannot hide a step')
  assert.ok(script.includes(`window['__asterRecord']`), 'a second install is refused, so one page reports once')
})

test('a password\'s value is never read into a step', () => {
  const script = recordInstallScript()
  // The only place the script may look at `el.value` for a fill is behind the password test; the step
  // that a password produces carries an empty value and lets main write its placeholder.
  assert.ok(script.includes("el.type === 'password'"), 'the password case has to be decided before the value is read')
  assert.ok(script.includes('target.secret = true'), 'the step has to say that a secret was typed, or replay cannot ask for it')
  assert.ok(!script.includes('value: el.value'), 'no step may carry a raw field value without passing the password test')
})
