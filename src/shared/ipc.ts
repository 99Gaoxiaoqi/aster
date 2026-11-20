// The IPC contract: one table of channel names and their wire shapes, read by all three sides.
//
// The breaks this exists to prevent were counted on 2026-11-20 (see HANDOFF "Disconnected
// channels"): a wire shape used to live in three hand-copied places — `preload/index.ts`,
// `renderer/src/bridge.ts`, and a component's `as unknown as` cast — with no mechanism forcing
// them to agree, so a component could call a channel nothing answers (`pins.list`), and a
// renderer could read a bridge key nothing exposes (`aster.scheduled`). One contract ends that:
// the preload exposure, the handler registration, and the renderer's type all derive from, or
// are checked against, this file.
//
// Scope discipline:
//
//   - Channels enter this table when they are migrated (or born) onto the contract. Existing
//     channels that still live outside are NOT listed here; the gate only checks what is listed,
//     and the list tightens batch by batch. Listing a channel before its handler exists would
//     make the gate lie about the world.
//   - Event payloads are typed here too, because `broadcast(event: unknown)` is the same disease
//     one layer over.
//
// This file compiles under both tsconfig.node and tsconfig.web: no Electron or Node types may
// appear here, only plain data shapes (same constraint as `site-info.ts`).

/** One request/response channel. The response type is what `Promise<T>` resolves to. */
export interface InvokeContract<TRequest, TResponse> {
  readonly channel: string
  /** Static request shape, for documentation and for tests that probe the wire. */
  readonly request: TRequest
  /** Static response shape, ditto. `void` channels still name their nothing. */
  readonly response: TResponse
}

/** One main-to-renderer broadcast, as it arrives on `aster:event`. */
export interface EventContract<TPayload> {
  /** The `app` field the event carries; the discriminator the renderer switches on. */
  readonly app: string
  readonly payload: TPayload
}

// --- pins -----------------------------------------------------------------------------------------

export interface PinRecord {
  readonly id: string
  readonly url: string
  readonly title: string
}

export const PIN_LIST = {
  channel: 'aster:pins:list',
  request: undefined as void,
  response: [] as PinRecord[]
} satisfies InvokeContract<void, PinRecord[]>

export const PIN_ADD = {
  channel: 'aster:pins:add',
  request: { url: '', title: '' } as { url: string; title: string },
  response: null as PinRecord | null
} satisfies InvokeContract<{ url: string; title: string }, PinRecord | null>

export const PIN_REMOVE = {
  channel: 'aster:pins:remove',
  request: '' as string,
  response: false as boolean
} satisfies InvokeContract<string, boolean>

// --- zoom -----------------------------------------------------------------------------------------

export const ZOOM_STEP = {
  channel: 'aster:zoom:step',
  request: 1 as 1 | -1,
  response: undefined as void
} satisfies InvokeContract<1 | -1, void>

export const ZOOM_RESET = {
  channel: 'aster:zoom:reset',
  request: undefined as void,
  response: undefined as void
} satisfies InvokeContract<void, void>

// --- suggest --------------------------------------------------------------------------------------

export const SUGGEST_QUERY = {
  channel: 'aster:suggest:query',
  request: '' as string,
  response: [] as string[]
} satisfies InvokeContract<string, string[]>

// --- cpu ------------------------------------------------------------------------------------------

export const CPU_WATCH = {
  channel: 'aster:cpu:watch',
  request: undefined as void,
  response: undefined as void
} satisfies InvokeContract<void, void>

// --- cpu events -----------------------------------------------------------------------------------

/**
 * The payload main actually broadcasts for `app: 'cpu'`, read off the `broadcast(` call in
 * `aster:cpu:watch` before this contract was written: `{ alarming: string[], recovered: string[] }` -
 * **tab ids as strings**, not objects. The first draft of this contract wrote `{ id, cpuPercent, at }`
 * because that is what `CpuSample` looks like upstream, and the contract then described a payload
 * nothing sends - a lie with a type signature. The consumer (`cpu-alert.ts`) narrows the ids back out
 * of the strings and resolves labels against the tab list itself, which is why the shape is ids.
 */
export const CPU_EVENT = {
  app: 'cpu',
  payload: {
    alarming: [] as string[],
    recovered: [] as string[]
  } as { alarming: string[]; recovered: string[] }
} satisfies EventContract<{ alarming: string[]; recovered: string[] }>

/** Every invoke channel, so a test can enumerate the contract without reflection. */
export const INVOKE_CONTRACT = [
  PIN_LIST,
  PIN_ADD,
  PIN_REMOVE,
  ZOOM_STEP,
  ZOOM_RESET,
  SUGGEST_QUERY,
  CPU_WATCH
] as const

/** Every event contract, same reason. */
export const EVENT_CONTRACT = [CPU_EVENT] as const
