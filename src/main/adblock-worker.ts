/**
 * Compiles one filter list for the subscription manager, off the main thread.
 *
 * The worker is created per list and terminated when it answers: the largest list is a few megabytes of
 * text and tens of thousands of rules, and keeping that heap alive between daily refreshes buys nothing.
 * The reply only carries data (`CompiledRule[]`), so structured cloning is enough - no functions cross.
 */
import { parentPort } from 'node:worker_threads'

import { compileRules } from './adblock'

parentPort?.once('message', (task: { text?: string }) => {
  try {
    const result = compileRules(typeof task.text === 'string' ? task.text : '')
    parentPort?.postMessage({ rules: result.rules, invalid: result.invalid.length })
  } catch (error) {
    parentPort?.postMessage({ error: error instanceof Error ? error.message : String(error) })
  }
})
