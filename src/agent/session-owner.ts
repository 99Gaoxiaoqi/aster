import type { AgentMessage, SkillStopReason } from '../shared/types'
import type { PiChatRecord } from './pi/chat-sessions'
import type { ChatRecord } from './chat-store'
import { session } from './session-state'
import { exclusiveWorkConflict, type ExclusiveAction, type ExclusivityState } from './skill-write-gate'

/**
 * The door in front of `session.status`.
 *
 * `#190` measured the field before this file existed: **18 write points in one file, in 12 functions, and
 * nothing anywhere that said which transitions exist**. Every read still says `session.status` - the door
 * is about writes only, so a reader keeps the shape it had and no call site changes because a value became
 * a method (the shell may not hold functions: `tests/session-state.test.ts` ④).
 *
 * ## Why a table, and why *this* table
 *
 * The table below is not the one in the design note. Four of its edges are here because the code actually
 * does them, and a door built from the note's table would throw on ordinary use:
 *
 *   idle -> idle      `configure` writes idle while the shell is already idle - the first configuration
 *                     after boot (:483). It is not a transition, and refusing it stops the process from
 *                     configuring itself; the live loop test found it by never answering at all.
 *   idle -> error     `continueQueue` records the image-switch problem as an error while idle (:674). The
 *                     comment calls that branch unreachable today; it is still the code's chosen ending for
 *                     it, so refusing the edge would turn "keep the message and say why" into a crash.
 *   error -> running  a new prompt after a failed run does not pass through idle. `beginPrompt` only
 *                     refuses while running or starting (:562), so `startPrompt` writes running straight
 *                     out of error (:610). The note's "error must go through idle first" describes
 *                     `run()`'s own retry rule (:1073 returns after recording), not the person's retry.
 *   running -> running  `run()` writes running at the top of every model/tool round (:1080), so any turn
 *                     that uses a tool passes through this edge a second time. `tests/agent-loop-live`
 *                     reddens if this edge is removed, which is how it was confirmed rather than argued.
 *
 * `error -> running` is the one edge no test used to exercise: with it refused, the only red file was this
 * door's own table test. `tests/agent-status-retry` now drives a real failing run and a real retry, so the
 * edge is witnessed by behaviour instead of by reading `beginPrompt`.
 *
 * The edges that are refused are the ones with no call site and no reason to acquire one: `error -> error`,
 * and anything written by something other than this file. Refused means thrown, not ignored - a status that
 * silently stays behind is exactly the failure this door exists to make visible.
 *
 * ## What it does not do
 *
 * No `emitState()`: publishing is a separate act that some call sites deliberately skip or defer (stop with
 * `deferEmit`, the skill flows that publish once at the end). Folding it in here would change when the page
 * hears about a status, which is a behaviour change this slice does not make.
 *
 * The conversation fields (`chat`, `transcript`, `wireHistory`) have their own doors further down.
 */
export type SessionStatus = 'idle' | 'running' | 'error'

/** Edges the code takes today, each one witnessed by a call site. `starting` is never written by this process. */
const ALLOWED: Record<SessionStatus, readonly SessionStatus[]> = {
  idle: ['idle', 'running', 'error'],
  running: ['idle', 'running', 'error'],
  error: ['idle', 'running']
}

/**
 * Every write to `session.status` in this process goes through here.
 *
 * `why` names the call site ("stop", "openChat"), and it is only used when the edge is refused: the
 * message has to say *who* wanted the move, or the next reader is left with "a transition was illegal"
 * and 18 candidates. It is not a log line and nothing reads it on the happy path.
 */
export function transitionStatus(previous: SessionStatus, next: SessionStatus, why: string): SessionStatus {
  if (previous !== 'idle' && previous !== 'running' && previous !== 'error') {
    // `starting` exists in the shared type and is never written by the agent process. If that changes, it
    // arrives here as an unhandled state rather than as a value this table quietly allows.
    throw new Error(`${why}: session.status was '${previous}', which this process does not write; add its edges before using it`)
  }
  if (!ALLOWED[previous].includes(next)) {
    throw new Error(`${why}: refusing ${previous} -> ${next}; the legal edges from '${previous}' are ${ALLOWED[previous].join(', ')}`)
  }
  return next
}

function writeStatusValue(next: SessionStatus): void {
  session.status = next
}

export function setStatus(next: SessionStatus, why: string): void {
  const previous = session.status as SessionStatus
  writeStatusValue(transitionStatus(previous, next, why))
}

/** Adopt the status of the conversation that just took the screen: a switch is not a run transition. */
export function adoptStatus(next: SessionStatus, why: string): void {
  if (next !== 'idle' && next !== 'running' && next !== 'error') {
    throw new Error(`${why}: session.status was '${next}', which this process does not write`)
  }
  writeStatusValue(next)
}

/**
 * The exclusivity gate: one non-run action at a time, and the stop-wait flag that keeps it shut.
 *
 * `#203` measured the two inputs before they moved: `session.exclusiveAction` had 5 write points in 4
 * functions, and the module-level `let stopping` had 4 writes in 2 (`sendNowHost` and `stop`). The pure
 * rule was already in `skill-write-gate.ts` with five call sites - but the *claim* was not one act:
 * `beginSkillWrite` decided the conflict, then wrote the field two lines later, with `endCurrentRun()`
 * and `abortController` between them. Nothing could interleave today because none of those lines awaits;
 * that is a property of the current body, not of the interface. Here the check and the write share one
 * function, so the window is not something a future edit can widen by accident.
 *
 * Four exits, each named after its caller's need:
 *
 *   exclusiveConflict(action)  the sentence, for callers that only ask (`openChat` refuses, never holds)
 *   claimExclusive(action)     refuses or takes the gate, in one step (`beginSkillWrite`)
 *   releaseExclusive(action)   clears only the claim this caller owns (`=== action`, kept from the hand version)
 *   withExclusive(action, fn)  claim before the first await, release in `finally` (card edit, Undo)
 *
 * `exclusiveWorkConflict` stays where it is: it is the rule, and this file is only its one caller now.
 * The tests drive the rule through this door, which is also the only way a test can see it - `index.ts`
 * cannot be imported without an Electron parent port.
 */
let exclusiveAction: ExclusiveAction | null = null
/** A Stop is waiting for tool work: the status word is already `idle`, so the gate needs this input. */
let stopping = false

/** The two inputs the rule needs, read at call time rather than captured. */
export const exclusivityState = (): ExclusivityState => ({ stopping, busy: exclusiveAction !== null })

/** The refusal sentence for an action, or null when the gate is open. */
export function exclusiveConflict(action: ExclusiveAction): string | null {
  return exclusiveWorkConflict(session.status, action, exclusivityState())
}

/**
 * Take the gate. The check and the write are one function with no `await` between them: a caller cannot
 * pass the check and then lose the race before the claim lands.
 */
export function claimExclusive(action: ExclusiveAction): void {
  const conflict = exclusiveConflict(action)
  if (conflict !== null) throw new Error(conflict)
  exclusiveAction = action
}

/** Clear only the claim this caller owns: a release naming another action leaves the gate closed. */
export function releaseExclusive(action: ExclusiveAction): void {
  if (exclusiveAction === action) exclusiveAction = null
}

/** Hold the gate across one awaited action: claimed before the first await, released in `finally`. */
export async function withExclusive<T>(action: ExclusiveAction, run: () => Promise<T>): Promise<T> {
  claimExclusive(action)
  try {
    return await run()
  } finally {
    releaseExclusive(action)
  }
}

/** A Stop starts waiting for tool work: `sendNowHost.beginStop` and `stop()` both end a run this way. */
export function beginStopWait(): void {
  stopping = true
}

/** The wait is over, with or without work to stop: both call sites clear it in a `finally`. */
export function endStopWait(): void {
  stopping = false
}

/**
 * Why the current (or just-finished) run ended early, when it did not finish on its own.
 *
 * A field on the run rather than a scan of the transcript for `status === 'stopped'`: at the moment a 2s
 * ceiling passes, the assistant message is still running, so a scan finds nothing and the reason lands on
 * whichever message happens to be stopped later - a tool call. The card reads this value, not the messages.
 *
 * This belongs with `stopping`, not with the conversation: it describes one run, it is never written to disk,
 * and its lifetime ends at the same three events that end the run's stop state. The three clear exits are
 * named after those events instead of sharing `clearAll()`, because a future caller has to say which event it
 * is handling; all of them still funnel through one assignment below. Reads go through `runStopReason()` so
 * there is only one field to inspect.
 */
let currentRunStopReason: SkillStopReason | undefined

/** The only assignment: every named exit and the real write pass through here. */
function setRunStopReason(next: SkillStopReason | undefined): void {
  currentRunStopReason = next
}

/** The current run's stop reason, or undefined when the last run did not stop early. */
export function runStopReason(): SkillStopReason | undefined {
  return currentRunStopReason
}

/** A new run starts: an old reason would describe somebody else's run. */
export function clearRunStopReasonAtRunStart(): void {
  setRunStopReason(undefined)
}

/** Another conversation takes the screen: its run-ending facts do not follow it here. */
export function clearRunStopReasonForConversationSwitch(): void {
  setRunStopReason(undefined)
}

/** A skill removal stopped nothing, so the reason still describes the previous run. */
export function clearRunStopReasonWhenRemovalStopsNothing(): void {
  setRunStopReason(undefined)
}

/** Record the reason a run actually ended early. */
export function recordRunStopReason(reason: SkillStopReason): void {
  setRunStopReason(reason)
}

/** Adopt the stop reason of the conversation that just took the screen. */
export function adoptRunStopReason(reason: SkillStopReason | undefined): void {
  setRunStopReason(reason)
}

/**
 * The conversation: `chat`, `transcript`, `wireHistory`.
 *
 * Measured on `361e83f`, in `src/agent/index.ts` and nowhere else - `git grep -n` for
 * `session.transcript =`, `session.chat =`, `session.wireHistory =`, `session.wireHistory.push`:
 *
 *   transcript    22 whole-array writes
 *   chat          14 writes - 7 of them the trio's first line, 7 a chat field on its own
 *   wireHistory    7 whole-array writes (always the trio's third line) + 6 appends
 *
 * A `git grep` for `session.chat\s*=` reports 17, because three of the matches are `session.chat ===`
 * comparisons. That is how `#190`'s "17 chat writes" and this door's "14" are both honest and different:
 * one number counts matches, the other counts assignments. Quote whichever one says its command.
 *
 * The record and its two arrays are one fact - `transcript` and `wireHistory` *are* `chat.messages` and
 * `chat.wireHistory` at every moment the trio is written - so there are two shapes of write, and each has
 * one door:
 *
 *   attachChat(chat)   the trio as one act; `null` means "no chat", which is two empty arrays
 *   patchChat(patch)   fields of the open chat only; the two arrays are left where they are
 *
 * The arrays on their own get five exits, each named after what its caller is doing. Two are *checked*
 * (`appendMessage`, `patchMessage`): the caller asserts something the door can verify cheaply, and a
 * violation is a bug worth throwing on. The other three cannot refuse, and the two that could be mistaken
 * for their checked siblings say so in their names:
 *
 *   appendWire(entry)        one wire entry while a turn is being built; the wire addresses nothing by id
 *   appendUnchecked(message) the streaming placeholder's first delta: once per turn, no duplicate scan
 *   patchUnchecked(m, p)     streaming text, tool progress, and the stop sweeps - match 0 or many
 *
 * An unchecked exit is not a weaker door for laziness: it is the honest name for a write that legitimately
 * matches nothing (`markStopped` with no running message) or runs hundreds of times per turn (one patch per
 * text delta). A checked exit that threw there would turn a normal turn into a crash.
 *
 * ## What the conversation doors do not do
 *
 * No `emitState()`, no `persistChat()`, no `chats.save()`: publishing and writing to disk stay at the call
 * site, because several flows deliberately publish once at the end or persist only when a turn settles.
 * Folding either in would change when the page or the file hears about a message.
 *
 * `persistChat` is also why the two arrays are not a permanent reference to the chat record: it rebuilds
 * `messages` from `transcript` (screenshots dropped) and writes that back to the open chat, so after a
 * persist the record's arrays are fresh copies. `attachChat` is then the only place that re-establishes
 * identity, and it does so with a check rather than a comment.
 */

/** The trio as one act. `null` is a real value: no chat open means both arrays are empty. */
export function attachChat(chat: PiChatRecord | ChatRecord | null): void {
  const record = chat as PiChatRecord | null
  session.chat = record
  session.transcript = record === null ? [] : record.messages
  // The guard is on this file's own work, not on the caller: a copy made "to be safe" would split the
  // conversation in two. The session owns one row array; UI updates must mutate it in place.
  if (record !== null && session.transcript !== record.messages) {
    throw new Error(`attachChat: the chat's own rows must be adopted, not copies (${record.id})`)
  }
}

/** One or more fields of the open chat. `undefined` removes the field rather than storing it empty. */
export function patchChat(patch: Partial<PiChatRecord>): void {
  const chat = session.chat
  if (chat === null) {
    // Refused, not ignored: a chat patch with no chat open is a call-ordering bug, and swallowing it would
    // look exactly like a field that simply did not change.
    throw new Error(`patchChat: no chat is open, so ${Object.keys(patch).join(', ')} had nowhere to land`)
  }
  const next = { ...chat, ...patch }
  for (const key of Object.keys(patch) as Array<keyof PiChatRecord>) {
    if (patch[key] === undefined) delete next[key]
  }
  session.chat = next
}

/**
 * One new turn or card. Refuses an id the transcript already has.
 *
 * The id is not decoration: `patchMessage` and `patchUnchecked` find their target by it, so a duplicate
 * would silently patch two messages at once - the card would show an edit on an answer, or a streaming
 * delta on a finished turn.
 */
/** Adopt a new transcript array (the live pi mapper's rows) without copying it. */
export function adoptTranscript(messages: AgentMessage[]): void {
  session.transcript = messages
}

export function appendMessage(message: AgentMessage): void {
  if (session.transcript.some((entry) => entry.id === message.id)) {
    throw new Error(`appendMessage: the transcript already has a message with id ${message.id}`)
  }
  session.transcript = [...session.transcript, message]
}

/**
 * The streaming placeholder: the empty assistant turn that the first text delta creates.
 *
 * Unchecked on purpose: it runs at most once per turn and the id is generated two lines above by
 * `crypto.randomUUID`, so the duplicate scan `appendMessage` does would only be paid to re-verify this
 * function's own caller.
 */
export function appendUnchecked(message: AgentMessage): void {
  session.transcript = [...session.transcript, message]
}

/** One message the caller believes is in the transcript. Refuses an id that is not. */
export function patchMessage(id: string, patch: Partial<AgentMessage>): void {
  if (!session.transcript.some((message) => message.id === id)) {
    throw new Error(`patchMessage: no message ${id} in the transcript`)
  }
  session.transcript = session.transcript.map((message) => (message.id === id ? { ...message, ...patch } : message))
}

/**
 * A patch by predicate: streaming text growth (one per delta), tool progress, and the stop sweeps that
 * give every already-stopped turn its reason. Matching zero messages is normal - a sweep over a transcript
 * with nothing to sweep - so this exit cannot refuse anything.
 */
export function patchUnchecked(
  match: (message: AgentMessage) => boolean,
  patch: (message: AgentMessage) => Partial<AgentMessage>
): void {
  session.transcript = session.transcript.map((message) => (match(message) ? { ...message, ...patch(message) } : message))
}
