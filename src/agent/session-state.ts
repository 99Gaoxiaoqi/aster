import type { StoredWireMessage } from './chat-store'
import type { AgentMessage, AgentState } from '../shared/types'
import type { QueueItem } from './message-queue'
import type { ExclusiveAction } from './skill-write-gate'
import type { ChatRecord, ChatStore } from './chat-store'
import type { EngineInfo, EngineSelection } from '../shared/engines'
import type { AgentEngine } from './engines/contract'
import type { EngineFailure } from '../shared/engine-failure'

/**
 * The agent session state that used to be a row of `let` bindings at the top of `agent/index.ts`.
 *
 * `index.ts` is the utility-process entry point: 2,977 lines, no exports, its whole interface being
 * `port.post` / `port.on`. After the tools were moved out (#106 knives 1 to 3) what remained was a
 * core of thirty module-level `let`s shared by most of the top-level functions, which is why nothing
 * else could be moved: a function that touches eighteen of them cannot travel without them.
 *
 * ## Why a writable object, not getters
 *
 * Measured before designing: `wireHistory` is replaced whole seven times (`wireHistory = chat.wireHistory`)
 * and mutated in place six more (`wireHistory.push(...)`). A read-only getter would fail all thirteen.
 * Whoever moves the next family will measure the same thing and reach the same answer, unless that
 * family turns out to be write-once - check before assuming this shape is the right one for it.
 *
 * ## Why the import face is pinned to one
 *
 * A writable object that anyone can import is a writable object that anyone can write. `index.ts` is
 * currently the only importer; `tests/session-state.test.ts` pins that count, pins the field being
 * declared once in this file and nowhere else, and pins the array identity so that a future change to a
 * getter returning a copy fails there rather than splitting the state in silence. Those three are source
 * text and runtime assertions, not hand readings - the hand readings taken while writing this slice
 * would have been gone by the next morning.
 *
 * ## What is not here yet
 *
 * One field. The other twenty-nine stay in `index.ts` until their own slice, because moving them
 * together is the 683-reference change this session already decided against: slices are cut by concept,
 * each small enough to read, each revertible on its own.
 */
export const session = {
  wireHistory: [] as StoredWireMessage[],
  transcript: [] as AgentMessage[],
  runtimeError: undefined as string | undefined,
  /** The structured half of the same moment: cause, model, status, host. Set and cleared with runtimeError. */
  runtimeFailure: undefined as EngineFailure | undefined,
  queue: [] as QueueItem[],
  /** Bumped by every configure; a discovery answer from an older provider is dropped. */
  engineGeneration: 0,
  generationToken: '0' as string,
  generation: 0,
  /** The non-run operation currently holding the files/selection (card edit, Undo, skill write). */
  exclusiveAction: null as ExclusiveAction | null,
  /**
   * Null until the composition root wires storage. Seventeen readers branch on that null, and seventeen
   * more assume it is set - so the initial value is the contract, and the order that fills it is the
   * second half of the same contract.
   */
  chats: null as ChatStore | null,
  status: 'idle' as AgentState['status'],
  selection: null as EngineSelection | null,
  /** What runs now, but is not the pair the chat asked for; discovery may still replace it. */
  selectionProvisional: false,
  /** Bumped by every explicit selection change; a discovery answer only applies when it has not. */
  selectionRevision: 0,
  chat: null as ChatRecord | null,
  /** The runners this process can use. Rebuilt when the provider changes. */
  engines: new Map<string, AgentEngine>(),
  /** The models those runners reported. Published in the state snapshot, so the screen lists what exists. */
  engineCatalog: [] as EngineInfo[],
  /** CLIs that exist but could not answer `--version`; the catalog hides them, the composer names them. */
  unavailableEngines: [] as NonNullable<AgentState['unavailableEngines']>,
  /** The last pi probe answer, so a manual re-check does not have to reload the ESM modules. */
  piSupportKnown: { available: false } as { available: boolean; problem?: string },
  /** How many automatic re-probes the current failure has spent. Reset by any clean look. */
  cliProbeRetries: 0,
  /** Bumped by every state snapshot so a late event cannot overwrite a newer one in the panel. */
  stateRevision: 0,
  /** The last MCP server problem, or null. Published in the state snapshot so the screen can say which server failed. */
  mcpProblem: null as string | null
}
