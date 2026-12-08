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
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const ROOT = process.env.ASTER_REPO_ROOT ?? ''
if (ROOT === '') throw new Error('the test runner must pass ASTER_REPO_ROOT')
const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8')

/** A bounded window after a signature; enough to see its first calls. */
const windowOf = (source: string, signature: string, length = 4_000): string => {
  const at = source.indexOf(signature)
  assert.ok(at >= 0, `missing signature: ${signature}`)
  return source.slice(at, at + length)
}

test('runOnce refuses image history before it resolves the endpoint or spawns', () => {
  const source = read('src/agent/engines/cli.ts')
  const runOnce = windowOf(source, 'const runOnce = async (', 6_000)
  const refusal = runOnce.indexOf('does not support image input')
  assert.ok(refusal >= 0, 'the CLI runner must name the refusal itself')
  const endpointAt = runOnce.indexOf('toolEndpointFor')
  const spawnAt = runOnce.indexOf('launchPlan')
  assert.ok(endpointAt > refusal && spawnAt > refusal, 'the check must run before the endpoint is awaited and before anything is spawned')
})

test('a run freezes its scope once and every model round reads that scope', () => {
  const source = read('src/agent/index.ts')
  // 2_500 rather than 1_500: the body has grown (the stop-reason reset sits before the run), and a byte
  // budget that close to the call makes a comment decide whether this passes. The window is here to say the
  // call is in *this* function, not to measure the function.
  const start = windowOf(source, 'function startPrompt(request: PromptRequest): void {', 2_500)
  assert.match(start, /turnScope\(selection,\s*chat\?\.id \?\? 'new'\)/, 'the run scope is created at start')
  assert.match(start, /run\(token, scope, runStart\)/, 'the same scope is handed to the run')

  const run = windowOf(source, 'async function run(token: string, scope: TurnScope | null, runStart: number)', 5_000)
  assert.match(run, /streamCompletion\(token, scope\)/, 'each round gets the frozen scope')

  const round = windowOf(source, 'async function streamCompletion(token: string, scope: TurnScope | null)', 3_000)
  assert.match(round, /engines\.get\(scope\.engineId\)/, 'the engine comes from the scope')
  assert.match(round, /model: scope\.model/, 'the model comes from the scope')
  assert.doesNotMatch(round, /model: selection\.model/, 'the global selection is not read per round')
})

test('cache edits, Undo, skill writes and chat switches all pass the gate', () => {
  const source = read('src/agent/index.ts')
  for (const signature of [
    'function beginSkillWrite(): string {',
    'async function answerSkillQuestion(messageId: string, answer: string): Promise<AgentState> {',
    'async function editSavedSkill(messageId: string, content: string): Promise<AgentState> {',
    'async function undoSavedSkill(messageId: string): Promise<AgentState> {',
    'function openChat(id: string): AgentState {'
  ]) {
    assert.match(windowOf(source, signature, 1_200), /exclusiveWorkConflict\(/, `${signature} must consult the gate`)
  }
  assert.match(
    windowOf(source, 'async function editSavedSkill(messageId: string, content: string): Promise<AgentState> {', 1_500),
    /withExclusive\('skill-edit'/
  )
  assert.match(
    windowOf(source, 'async function undoSavedSkill(messageId: string): Promise<AgentState> {', 1_500),
    /withExclusive\('skill-undo'/
  )
})

test('skill save and Undo go through the card planner and the staleness token', () => {
  const source = read('src/agent/index.ts')
  const write = windowOf(source, 'async function runSkillWrite(', 6_000)
  assert.match(write, /savedSkillCard\(folder, previous, content\)/, 'the card action comes from the folder')
  assert.match(write, /skillWriteIsCurrent\(token, generationToken\)/, 'a stale write publishes nothing')
  const undo = windowOf(source, 'async function undoSavedSkill(messageId: string): Promise<AgentState> {', 3_500)
  assert.match(undo, /planSkillUndo\(/, 'Undo uses the tested plan')
})

test('the offer writer cannot wait forever', () => {
  const source = read('src/agent/index.ts')
  const writer = windowOf(source, 'async function offerWriterTurn(prompt: string)', 2_500)
  assert.match(writer, /withTimeout\(/, 'the background turn is bounded by a deadline')
  assert.match(writer, /OFFER_WRITE_TIMEOUT_MS,/, 'and by the constant, not a literal in the call')
  assert.match(writer, /controller\.abort\(\)/, 'the deadline also frees the provider request')
  assert.doesNotMatch(writer, /new AbortController\(\)\.signal/, 'a signal nobody owns is the wait this fixes')
  const deadline = windowOf(source, 'const OFFER_WRITE_TIMEOUT_MS =', 40)
  assert.match(deadline, /60_000/, '60s: past every round that worked, well short of the 90s+ hang')
})

test('the main-process draft read passes chatId and checks real paths', () => {
  const main = read('src/main/index.ts')
  assert.match(
    main,
    /readDraftMedia\(join\(app\.getPath\('userData'\), DRAFT_MEDIA_ROOT\), chatId, path\)/,
    'the IPC handler must name the conversation, not only the path'
  )
  const media = read('src/main/draft-media.ts')
  assert.match(media, /realpathSync\(folder\)/, 'the folder is resolved through links')
  assert.match(media, /realpathSync\(path\)/, 'the file is resolved through links')
})
