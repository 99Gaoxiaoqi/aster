/**
 * Every tool call ends.
 *
 * pi awaits each tool's `execute()` as it is, and `AgentSession.abort()` waits for the run to
 * settle. A tool that ignores its abort signal or waits on something that never answers would hold
 * the whole run - and Stop - past the two-second budget. Every tool is therefore wrapped here:
 *
 *   - raced against the run's signal, with a short grace period for the underlying work to unwind;
 *   - bounded by a per-tool timeout table (a timeout is reported to the model as an error result);
 *   - marked `executionMode: 'sequential'` because Aster's tools are stateful ordered actions.
 */
import type { AgentToolResult, ToolDefinition } from '@earendil-works/pi-coding-agent'
import { captureForModel } from '../screenshot-policy'

const SECOND = 1000
const MINUTE = 60 * SECOND

/** A tool without an explicit limit. */
export const DEFAULT_TOOL_TIMEOUT_MS = MINUTE

/**
 * How long a tool may take to unwind after the run's signal aborts before the guard rejects on its
 * behalf. Below the 2 s stop budget so Stop always settles inside it.
 */
export const ABORT_GRACE_MS = 500

/** What a stop makes of a call still running when the grace period ends. */
export const ABORTED = 'Operation aborted'

export class ToolTimeoutError extends Error {
  readonly toolName: string
  readonly timeoutMs: number

  constructor(toolName: string, timeoutMs: number) {
    super(
      toolName +
        ' got no answer within ' +
        Math.round(timeoutMs / SECOND) +
        ' s and was given up on. Try again, or another way.'
    )
    this.name = 'ToolTimeoutError'
    this.toolName = toolName
    this.timeoutMs = timeoutMs
  }
}

/** Per tool: what it does bounds how long it may take. Mirrors Kaze's table for the same seams. */
export const TOOL_TIMEOUTS: Readonly<Record<string, number>> = {
  list_tabs: 10 * SECOND,
  read_tab: 40 * SECOND,
  screenshot_tab: 40 * SECOND,
  open_tab: 15 * SECOND,
  navigate_tab: 30 * SECOND,
  close_tab: 10 * SECOND,
  list_requests: 15 * SECOND,
  read_response: 30 * SECOND,
  network_start: 15 * SECOND,
  observe: 40 * SECOND,
  act: 40 * SECOND,
  expect: 40 * SECOND,
  list_skills: 10 * SECOND,
  read_skill: 10 * SECOND,
  replay_skill: 60 * SECOND,
  list_media: 15 * SECOND,
  download_video: 15 * MINUTE,
  confirm_action: 30 * MINUTE,
  delegate: 60 * MINUTE,
  media: 60 * MINUTE,
  web_search: MINUTE,
  fetch_page: MINUTE
}

export const toolTimeout = (name: string): number => TOOL_TIMEOUTS[name] ?? DEFAULT_TOOL_TIMEOUT_MS

type PiContent = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }

const modelText = (result: unknown): string => {
  const encoded = JSON.stringify(result)
  return encoded === undefined ? String(result) : encoded
}

/**
 * The success shape pi expects: model-facing content + full structured details for the UI.
 * `screenshot_tab` goes through the existing screenshot policy; the image is carried inside the
 * tool result when the model accepts images, otherwise the model only gets the policy notice.
 */
export const normalizeToolResult = (
  toolName: string,
  result: unknown,
  supportsImages: boolean
): AgentToolResult<unknown> => {
  if (toolName === 'screenshot_tab') {
    const capture = captureForModel(result, supportsImages)
    if (capture !== null) {
      const content: PiContent[] = [{ type: 'text', text: capture.notice }]
      if (capture.image !== undefined) {
        content.push({ type: 'image', data: capture.image.data, mimeType: capture.image.mediaType })
      }
      return { content, details: result }
    }
  }
  return { content: [{ type: 'text', text: modelText(result) }], details: result }
}

/** The error shape pi records with `isError: true`; details keep the message for the UI row. */
export const normalizeToolError = (error: unknown): AgentToolResult<{ error: string }> => {
  const message = error instanceof Error ? error.message : String(error)
  return {
    content: [{ type: 'text', text: JSON.stringify({ error: message }) }],
    details: { error: message },
    isError: true
  }
}

// pi's type is generic over each tool's parameters/details: guard any tool, whatever they are.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyTool = ToolDefinition<any, any, any>

export interface GuardOptions {
  timeoutMs?: number
  graceMs?: number
  timeouts?: Readonly<Record<string, number>>
}

/** `tool`, its calls raced against the run's signal and its own timeout, marked sequential. */
export function guardTool<T extends AnyTool>(tool: T, options: GuardOptions = {}): T {
  const timeoutMs = options.timeoutMs ?? options.timeouts?.[tool.name] ?? toolTimeout(tool.name)
  const graceMs = options.graceMs ?? ABORT_GRACE_MS
  const execute: AnyTool['execute'] = (id, params, signal, onUpdate, ctx) => {
    if (signal?.aborted) return Promise.reject(new Error(ABORTED))
    const own = new AbortController()
    return new Promise((resolve, reject) => {
      let grace: NodeJS.Timeout | undefined
      const done = (): void => {
        clearTimeout(timer)
        if (grace !== undefined) clearTimeout(grace)
        signal?.removeEventListener('abort', stop)
      }
      const fail = (error: Error): void => {
        done()
        reject(error)
      }
      const stop = (): void => {
        own.abort(new Error(ABORTED))
        grace = setTimeout(() => fail(new Error(ABORTED)), graceMs)
      }
      const timer = setTimeout(() => {
        const error = new ToolTimeoutError(tool.name, timeoutMs)
        own.abort(error)
        fail(error)
      }, timeoutMs)
      signal?.addEventListener('abort', stop, { once: true })
      let work: Promise<AgentToolResult<unknown>>
      try {
        work = Promise.resolve(tool.execute(id, params, own.signal, onUpdate, ctx))
      } catch (error) {
        work = Promise.reject(error)
      }
      work.then(
        (result) => {
          done()
          resolve(result)
        },
        (error: unknown) => {
          done()
          reject(error instanceof Error ? error : new Error(String(error)))
        }
      )
    })
  }
  return { ...tool, executionMode: 'sequential', execute }
}

export const guardTools = <T extends AnyTool>(tools: T[], options: GuardOptions = {}): T[] =>
  tools.map((tool) => guardTool(tool, options))
