/**
 * @kind regression
 *
 * The review's finding each time was the same shape: the rule was written and tested, but the call
 * site still took the old path. These assertions read the process entry points and check the wiring
 * itself - which helper a function calls, in which order - because `src/agent/index.ts` cannot be
 * imported without an Electron parent port.
 *
 * This is deliberately shallow (a window of source after the signature), not a test of behavior:
 * behavior for the helpers lives in their own test files. What it catches is a later edit quietly
 * removing the call, which is exactly the class of defect being fixed.
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { bodyOf, codeOnly, lineOf } from './support/source-window.js'

const ROOT = process.env.ASTER_REPO_ROOT ?? ''
if (ROOT === '') throw new Error('the test runner must pass ASTER_REPO_ROOT')
// Newlines are left alone on purpose. The windows below end at `\n}` and `\n`, which a CRLF file still
// contains, and no assertion here looks at `\r` - so normalising would be a habit rather than a fix, and it
// would hide the day a boundary starts depending on the newline form.
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8')

/**
 * A window, with its comments removed: what it *does*, not what it says.
 *
 * The floor inside `bodyOf` is measured on the raw slice on purpose - a floor calibrated against stripped text
 * would drift every time a comment is edited, and its job is to notice a cut, not a tidy-up. Stripping after
 * the floor is checked keeps both: a truncation still trips the floor, and `// resumeRun(id)` no longer reads
 * like `resumeRun(id)` to `indexOf`.
 */
const bodyCode = (source: string, signature: string, minChars: number): string =>
  codeOnly(bodyOf(source, signature, minChars))

const lineCode = (source: string, signature: string, minChars: number): string =>
  codeOnly(lineOf(source, signature, minChars))

/** A function nested inside a factory (chat-actions.ts), closing on a two-space-indented brace. */
const actionBody = (source: string, signature: string, minChars: number): string => {
  const at = source.indexOf(signature)
  assert.ok(at >= 0, `missing signature: ${signature}`)
  const end = source.indexOf('\n  }', at)
  assert.ok(end > at, `${signature} does not close on an indented line`)
  const body = codeOnly(source.slice(at, end + 4))
  assert.ok(body.length >= minChars, `${signature} came out ${body.length} chars, under the ${minChars} this call needs`)
  return body
}

test('runOnce refuses image history before it resolves the endpoint or spawns', () => {
  const source = read('src/agent/engines/cli.ts')
  const runOnce = bodyCode(source, 'const runOnce = async (', 4_000)
  const refusal = runOnce.indexOf('does not support image input')
  assert.ok(refusal >= 0, 'the CLI runner must name the refusal itself')
  const endpointAt = runOnce.indexOf('toolEndpointFor')
  const spawnAt = runOnce.indexOf('launchPlan')
  assert.ok(endpointAt > refusal && spawnAt > refusal, 'the check must run before the endpoint is awaited and before anything is spawned')
})

test('a run goes through the live pi session with the selected model and guarded tools', () => {
  const source = read('src/agent/index.ts')
  const start = bodyCode(source, 'async function startPrompt(rt: ChatRuntime, request: PromptRequest, wireText?: string): Promise<void> {', 500)
  assert.match(start, /ensureLiveSession\(/, 'the run builds or reuses the live pi session at start')
  assert.match(start, /runPrompt\(/, 'the run hands the request to the pi prompt runner')

  const run = bodyCode(source, 'async function runPrompt(', 1_000)
  assert.match(run, /live\.handle\.session\.setActiveToolsByName\(/, 'the run declares the active tools on the session')
  assert.match(run, /live\.handle\.session\.prompt\(/, 'the SDK session owns the model round')
})

test('cache edits, Undo, skill writes and chat switches all pass the gate', () => {
  const index = read('src/agent/index.ts')
  const chatActions = read('src/agent/chat-actions.ts')
  const writePipeline = read('src/agent/skill-write.ts')
  // Since #203 the rule (`exclusiveWorkConflict`) is consulted inside `session-owner.ts`, so what a caller
  // has to show is that it goes through a door rather than that it names the rule: `openChat` only asks,
  // `beginSkillWrite` claims, and the two card actions claim-and-release around their await. The write
  // pipeline moved in #209, so its three windows follow the code; Undo and openChat stay in index.ts.
  for (const [source, signature, door] of [
    [writePipeline, 'function beginSkillWrite(host: SkillWriteHost): { token: string; signal: AbortSignal } {', /claimExclusive\('skill-write'\)/],
    [writePipeline, 'async function answerQuestion(host: SkillWriteHost, messageId: string, answer: string): Promise<AgentState> {', /exclusiveConflict\('skill-write'\)/],
    [writePipeline, 'async function editCard(host: SkillWriteHost, messageId: string, content: string): Promise<AgentState> {', /withExclusive\('skill-edit'/],
    [index, 'async function undoSavedSkill(messageId: string): Promise<AgentState> {', /withExclusive\('skill-undo'/],
    [chatActions, 'const openChat = async (id: string): Promise<AgentState> => {', /exclusiveConflict\('switch-chat'\)/]
  ] as const) {
    assert.match(actionBody(source, signature, 200), door, `${signature} must consult the gate`)
  }
  assert.match(
    bodyCode(writePipeline, 'async function editCard(host: SkillWriteHost, messageId: string, content: string): Promise<AgentState> {', 500),
    /withExclusive\('skill-edit'/
  )
  assert.match(
    bodyCode(index, 'async function undoSavedSkill(messageId: string): Promise<AgentState> {', 1_000),
    /withExclusive\('skill-undo'/
  )
})

test('skill save and Undo go through the card planner and the staleness token', () => {
  const writePipeline = read('src/agent/skill-write.ts')
  const write = bodyCode(writePipeline, 'async function runSkillWrite(', 2_500)
  assert.match(write, /savedSkillCard\(folder, previous, content\)/, 'the card action comes from the folder')
  assert.match(write, /skillWriteIsCurrent\(token, session\.generationToken\)/, 'a stale write publishes nothing')
  const undo = bodyCode(read('src/agent/index.ts'), 'async function undoSavedSkill(messageId: string): Promise<AgentState> {', 1_000)
  assert.match(undo, /planSkillUndo\(/, 'Undo uses the tested plan')
})

test('the offer writer cannot wait forever', () => {
  // The deadline moved with the turn in #196: the shared background turn owns the timer, and the offer
  // writer is the caller that sets it. Asserting it in `index.ts` now would pass on a comment alone.
  const source = read('src/agent/background-turn.ts')
  const writer = bodyCode(source, 'const offerWriter = async (prompt: string)', 500)
  assert.match(writer, /milliseconds: OFFER_WRITE_TIMEOUT_MS,/, 'the deadline is the constant, not a literal in the call')
  const turn = actionBody(source, 'const runBackgroundTurn = async (', 2_000)
  assert.match(turn, /withTimeout\(/, 'the background turn is bounded by a deadline when one is given')
  assert.match(turn, /controller\.abort\(\)/, 'the deadline also frees the provider request')
  assert.doesNotMatch(turn, /signal: new AbortController\(\)\.signal/, 'a signal nobody owns is the wait this fixes')
  const deadline = lineCode(source, 'const OFFER_WRITE_TIMEOUT_MS =', 20)
  assert.match(deadline, /60_000/, '60s: past every round that worked, well short of the 90s+ hang')
})

test('a stop ends the run, records why, and is not published as an error', () => {
  const source = read('src/agent/index.ts')
  const stopFn = bodyCode(source, 'async function stop(', 1_500)
  // The counter alone ends nothing: the run compares its own token against `generationToken`, so a stop that
  // moved only one of them left the aborted turn's rejection coming back as a failure of that turn.
  assert.match(stopFn, /endCurrentRun\(\)/, 'the stop has to move the token, not only the counter')
  assert.match(stopFn, /markStopReason\('user'\)/, 'a stop the person pressed records why the run ended')
  assert.match(stopFn, /setRuntimeError\(stopRuntimeError\(outcome\)\)/, 'one place decides which stop is an error')
  assert.doesNotMatch(
    stopFn,
    /runtimeError = describeStop\(/,
    'a clean stop writes "Stopped." into the error field, which the panel renders as needs-attention'
  )

  const fresh = actionBody(read('src/agent/chat-actions.ts'), 'const newChat = async (): Promise<AgentState> => {', 600)
  // The chat transitions moved to chat-actions in #236. The host's setIdle is the door that reaches
  // setStatus('idle') in index.ts; pin both halves so a new chat cannot be left needing attention or
  // assign the field directly.
  assert.match(fresh, /host\.setIdle\(/, 'a new chat reaches idle through the host door')
  assert.doesNotMatch(fresh, /session\.status\s*=(?!=)/, 'and it never assigns the field')
  assert.match(
    source,
    /setIdle: \(why\) => \{\s*\n\s*setStatus\('idle', why\)/,
    'the host idle door uses the status door with an explicit argument'
  )
  // Same behaviour, new spelling since #205: the stop reason is cleared by the shared reset, so the
  // assertion follows the call. What it guards - a new chat must not inherit the previous stop reason - has
  // not changed, and `session-state.test.ts` ⑭ pins that the reset's body actually clears the field.
  assert.match(fresh, /resetConversationScopedState\(\)/, 'a new chat does not inherit the last stop reason')
})

test('a stop reason is cleared where a run is not the current one any more', () => {
  const source = read('src/agent/index.ts')
  // `runEnd` refuses a reason for a card that never saw its own run, but the field itself must not go on
  // describing a finished run across conversations either (#13): the two halves are checked here because a
  // missing clear produces a state that looks valid.
  // #205: the clear lives in `resetConversationScopedState` and the four switches call it. Two assertions
  // keep both halves honest - each switch goes through the door, and the door clears the field.
  const chatActions = read('src/agent/chat-actions.ts')
  for (const signature of [
    'const newChat = async (): Promise<AgentState> => {',
    'const openChat = async (id: string): Promise<AgentState> => {',
    'const branchChat = async (input: { messageId: string; chatId?: string }): Promise<AgentState> => {',
    'const deleteChat = async (id: string): Promise<AgentState> => {'
  ]) {
    const body = actionBody(chatActions, signature, 300)
    assert.match(body, /resetConversationScopedState\(\)/, `${signature} leaves the previous run's stop reason behind`)
  }
  assert.match(
    bodyCode(source, 'function resetConversationScopedState(): void {', 160),
    /clearRunStopReasonForConversationSwitch\(\)/,
    'the shared reset names the conversation-switch exit'
  )
  assert.match(
    bodyCode(source, 'async function startPrompt(rt: ChatRuntime, request: PromptRequest, wireText?: string): Promise<void> {', 500),
    /clearRunStopReasonAtRunStart\(\)/,
    'the run-start exit is a named call, not a field write'
  )
  const removal = bodyCode(source, 'async function stopSkillRuns(name: string)', 900)
  assert.match(
    removal,
    /if \(!plan\.stopRunning\) \{[^}]*clearRunStopReasonWhenRemovalStopsNothing\(\)/,
    'a removal that stops nothing names the exit that clears the reason it did not use'
  )
})

test('the main-process draft read passes chatId and checks real paths', () => {
  // The handler may live in the composition root or in its family file under `src/main/ipc/` (#92).
  // Reading only `index.ts` would keep this green after an extraction - by finding nothing to check.
  const handlers = [read('src/main/index.ts')]
  for (const name of readdirSync(path.join(ROOT, 'src/main/ipc'))) {
    if (name.endsWith('.ts')) handlers.push(read(`src/main/ipc/${name}`))
  }
  const main = handlers.join('\n')
  assert.match(
    main,
    /readDraftMedia\(join\((?:deps\.)?app\.getPath\('userData'\), DRAFT_MEDIA_ROOT\), chatId, path\)/,
    'the IPC handler must name the conversation, not only the path'
  )
  const media = read('src/main/draft-media.ts')
  assert.match(media, /realpathSync\(folder\)/, 'the folder is resolved through links')
  assert.match(media, /realpathSync\(path\)/, 'the file is resolved through links')
})

test('the fetch bridge is enabled by the host handshake before configure', () => {
  const start = bodyCode(read('src/main/agent-host.ts'), 'start(): void {', 400)
  const bridgeAt = start.indexOf("child.postMessage({ type: 'fetchBridge' }")
  const configureAt = start.indexOf('void this.configure(')
  assert.ok(bridgeAt >= 0, 'the host must announce the fetch bridge to the child')
  assert.ok(configureAt > bridgeAt, 'the bridge must be enabled before the first configure call')
  const agent = read('src/agent/index.ts')
  assert.doesNotMatch(agent.slice(0, agent.indexOf("port.on('message'")), /installAgentFetch\(\)/, 'importing the agent must not replace fetch before the host opts in')
  assert.match(agent, /if \(message\.type === 'fetchBridge'\) \{\s*installAgentFetch\(\)/, 'the agent installs fetch only on the host handshake')
})
