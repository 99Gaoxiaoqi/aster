/**
 * @kind detection
 *
 * The unresponsive page reaches a listener, a state machine, a dialog and an answer.
 *
 * `page-hang.ts` was complete and tested while nothing imported it, which is the shape this project keeps
 * recording: the module is right, the connection is missing, and no gate can see the difference. This file pins
 * the four hops - Chromium's event pair in `browser-manager`, the single state machine, the broadcast, and a
 * renderer that draws the row and calls back. The state machine's own rules (grace, no nagging, another tab does
 * not close this dialog) stay in `page-hang.test.ts`; repeating them here would test the module twice and the
 * wiring zero times.
 *
 * Layer 3 - a real page actually hanging and the row appearing - needs a window and a page told to block.
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { codeOnly, effectiveLines } from './support/source-window.js'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8')
const code = codeOnly

/** Every file that may register a handler: the root plus one file per family under `src/main/ipc/`. */
const handlerCorpus = (): string => {
  const files = [read('src/main/index.ts')]
  for (const name of readdirSync(path.join(REPO_ROOT, 'src/main/ipc'))) {
    if (name.endsWith('.ts')) files.push(read(`src/main/ipc/${name}`))
  }
  return code(files.join('\n'))
}

test('browser-manager listens to both reports and feeds the state machine', () => {
  // #176 moved the state machine into TabStore; the listener stays in the manager and the reducer stays
  // in page-hang, so the four hops now span two files.
  const manager = code(read('src/main/browser-manager.ts'))
  const store = code(read('src/main/tab-store.ts'))
  assert.match(store, /import\s*\{[\s\S]*?applyHangEvent[\s\S]*?\}\s*from '\.\/page-hang'/, 'page-hang is not imported')
  assert.match(manager, /wc\.on\('unresponsive'/, 'no unresponsive listener: a hang would be silent')
  assert.match(manager, /wc\.on\('responsive'/, 'no responsive listener: a recovered page would leave its dialog up')
  assert.match(manager, /\.hangEvent\(/, 'the events are heard but never handed to the state machine')
  assert.match(store, /applyHangEvent\(/, 'the store keeps a hang state it never advances')
  assert.match(store, /dialogDue\(/, 'the grace period is not consulted, so the row would appear instantly')
})

test('the dialog is broadcast, and the answer comes back through one channel', () => {
  const main = code(read('src/main/index.ts'))
  assert.match(main, /manager\.hangSink = \(dialog\) => sendTo\(context, \{ type: 'hang', dialog \}\)/, 'the state never reaches a window')
  assert.match(handlerCorpus(), /handleIpc\('aster:page:hang'/, 'there is no way to answer the dialog')
  assert.match(read('src/preload/index.ts'), /invoke\('aster:page:hang'/, 'the preload does not expose the answer')
  assert.match(read('src/shared/ipc.ts'), /'aster:page:hang':/, 'the contract does not declare the answer')
})

test('the renderer draws the prompt and both buttons answer main', () => {
  const prompt = code(read('src/renderer/src/page-hang-prompt.tsx'))
  assert.match(prompt, /payload\.type !== 'hang'/, 'the component ignores the event it is for')
  assert.match(prompt, /window\.aster\.page\.hang\('wait'\)|answer\('wait'\)/, 'the wait button does nothing')
  assert.match(prompt, /answer\('stop'\)/, 'the stop button does nothing')
  assert.match(prompt, /hang\.recovered/, 'a stop after recovery is silent')
  // Whole line, not a substring: `{/* <PageHangPrompt /> */}` is how this component would be commented
  // out, and the old local `code()` stripped it only because it opened a block at any `/*` - the same rule
  // that ate thirty real lines elsewhere in this tree.
  assert.ok(effectiveLines(read('src/renderer/src/App.tsx')).includes('<PageHangPrompt />'), 'the prompt is never mounted')
})

test('closing the hung tab withdraws its question', () => {
  // The reset moved with the state: `TabStore.delete` is now the one place that knows a tab is gone.
  const manager = code(read('src/main/browser-manager.ts'))
  const close = /closeTab\(id: number\): void \{[\s\S]*?\n  \}/.exec(manager)
  assert.ok(close !== null, 'closeTab is missing')
  assert.match(close[0], /this\.tabs\.delete\(/, 'closeTab no longer removes the tab through the store')
  const store = code(read('src/main/tab-store.ts'))
  const del = /override delete\(id: number\): boolean \{[\s\S]*?\n  \}/.exec(store)
  assert.ok(del !== null, 'TabStore.delete is missing')
  assert.match(del[0], /resetHang\(\)/, 'a closed tab leaves the dialog pointing at a tab that no longer exists')
})
