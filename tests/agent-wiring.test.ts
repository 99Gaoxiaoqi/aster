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

/**
 * Everything from a signature to the `}` that closes it on its own line.
 *
 * These assertions used to read a fixed number of characters after the signature, which turns a comment into
 * a verdict: this lane grew `startPrompt` by 77 characters and a wiring test went red on main while the lane
 * read green, five characters short of the cut. A byte budget is also not what any of them meant - they say
 * "this call is inside that function", and nine of the ten windows were already longer than the function.
 */
const bodyOf = (source: string, signature: string): string => {
  const at = source.indexOf(signature)
  assert.ok(at >= 0, `missing signature: ${signature}`)
  const end = source.indexOf('\n}', at)
  assert.ok(end > at, `${signature} does not close on a line of its own, so its body cannot be bounded`)
  return source.slice(at, end + 2)
}

/** One line, for a declaration whose whole meaning is on it. */
const lineOf = (source: string, signature: string): string => {
  const at = source.indexOf(signature)
  assert.ok(at >= 0, `missing signature: ${signature}`)
  const end = source.indexOf('\n', at)
  return source.slice(at, end === -1 ? source.length : end)
}

test('runOnce refuses image history before it resolves the endpoint or spawns', () => {
  const source = read('src/agent/engines/cli.ts')
  const runOnce = bodyOf(source, 'const runOnce = async (')
  const refusal = runOnce.indexOf('does not support image input')
  assert.ok(refusal >= 0, 'the CLI runner must name the refusal itself')
  const endpointAt = runOnce.indexOf('toolEndpointFor')
  const spawnAt = runOnce.indexOf('launchPlan')
  assert.ok(endpointAt > refusal && spawnAt > refusal, 'the check must run before the endpoint is awaited and before anything is spawned')
})

test('a run freezes its scope once and every model round reads that scope', () => {
  const source = read('src/agent/index.ts')
  const start = bodyOf(source, 'function startPrompt(request: PromptRequest): void {')
  assert.match(start, /turnScope\(selection,\s*chat\?\.id \?\? 'new'\)/, 'the run scope is created at start')
  assert.match(start, /run\(token, scope, runStart\)/, 'the same scope is handed to the run')

  const run = bodyOf(source, 'async function run(token: string, scope: TurnScope | null, runStart: number)')
  assert.match(run, /streamCompletion\(token, scope\)/, 'each round gets the frozen scope')

  const round = bodyOf(source, 'async function streamCompletion(token: string, scope: TurnScope | null)')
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
    assert.match(bodyOf(source, signature), /exclusiveWorkConflict\(/, `${signature} must consult the gate`)
  }
  assert.match(
    bodyOf(source, 'async function editSavedSkill(messageId: string, content: string): Promise<AgentState> {'),
    /withExclusive\('skill-edit'/
  )
  assert.match(
    bodyOf(source, 'async function undoSavedSkill(messageId: string): Promise<AgentState> {'),
    /withExclusive\('skill-undo'/
  )
})

test('skill save and Undo go through the card planner and the staleness token', () => {
  const source = read('src/agent/index.ts')
  const write = bodyOf(source, 'async function runSkillWrite(')
  assert.match(write, /savedSkillCard\(folder, previous, content\)/, 'the card action comes from the folder')
  assert.match(write, /skillWriteIsCurrent\(token, generationToken\)/, 'a stale write publishes nothing')
  const undo = bodyOf(source, 'async function undoSavedSkill(messageId: string): Promise<AgentState> {')
  assert.match(undo, /planSkillUndo\(/, 'Undo uses the tested plan')
})

test('the offer writer cannot wait forever', () => {
  const source = read('src/agent/index.ts')
  const writer = bodyOf(source, 'async function offerWriterTurn(prompt: string)')
  assert.match(writer, /withTimeout\(/, 'the background turn is bounded by a deadline')
  assert.match(writer, /OFFER_WRITE_TIMEOUT_MS,/, 'and by the constant, not a literal in the call')
  assert.match(writer, /controller\.abort\(\)/, 'the deadline also frees the provider request')
  assert.doesNotMatch(writer, /new AbortController\(\)\.signal/, 'a signal nobody owns is the wait this fixes')
  const deadline = lineOf(source, 'const OFFER_WRITE_TIMEOUT_MS =')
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
