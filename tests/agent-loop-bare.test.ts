/**
 * @kind experiment
 *
 * The empty state: an install that has never configured a provider. The panel disables its composer for
 * this state, but a disabled button is a UI fact, not a guarantee about the channel - so this asks the
 * agent process directly and checks it answers with a named refusal.
 *
 * Its own file, not a second test in agent-loop-live: the agent module binds its parent port once, at
 * import, so a second import in the same process keeps the first test's port and the call is never
 * delivered. That is a property of the module, not of the claim.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

type AnyMessage = Record<string, unknown>

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

test('without a configured provider the prompt is refused by name, not silently dropped', async () => {
  const posted: AnyMessage[] = []
  let deliver: ((message: AnyMessage) => void) | undefined
  const port = {
    on(_event: string, handler: (event: { data: unknown }) => void): void {
      deliver = (message: AnyMessage) => handler({ data: message })
    },
    postMessage(message: AnyMessage): void {
      posted.push(message)
    }
  }
  ;(process as unknown as { parentPort: unknown }).parentPort = port
  await import('../src/agent/index.js')

  deliver?.({ type: 'call', id: 9, method: 'prompt', params: { text: 'hello' } })
  for (let waited = 0; waited < 3000; waited += 20) {
    const answer = posted.find((entry) => entry.type === 'result' && entry.id === 9)
    if (answer !== undefined) {
      const outcome = answer.outcome as { ok?: boolean; error?: string }
      assert.equal(outcome.ok, false, 'an unconfigured prompt is a refusal')
      assert.match(outcome.error ?? '', /Configure a model provider first/)
      return
    }
    await wait(20)
  }
  throw new Error('the unconfigured prompt was never answered')
})
