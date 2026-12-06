/**
 * Sub-agent execution: independent helpers, each a fresh conversation, at most three at once.
 *
 * The engine, the tools and the browser all arrive as injected functions. That keeps this module
 * about the loop - who runs, when a step is reported, how one stops - and leaves the agent process to
 * own which engine and which model the helpers use.
 */
import {
  SUBAGENT_MAX_TURNS,
  helperSummary,
  helperWorkers,
  type SubagentInfo,
  type SubagentTask
} from '../shared/agent-subagents'
import type { StoredWireMessage } from './chat-store'
import type { PendingToolCall, ToolFunctionSpec } from './engine'

export interface HelperTurn {
  content: string
  toolCalls: PendingToolCall[]
}

export interface SubagentRuntimeDeps {
  tasks: readonly SubagentTask[]
  callId: string
  signal?: AbortSignal
  systemPrompt: string
  tools: readonly ToolFunctionSpec[]
  /** One model turn for a helper. Its own engine and model have already been chosen by the caller. */
  turn(input: {
    history: readonly StoredWireMessage[]
    conversationId: string
    signal: AbortSignal
    onText: (delta: string) => void
  }): Promise<HelperTurn>
  /** Execute one tool the helper called. The helper's `delegate` is refused by the caller. */
  execute(name: string, args: Record<string, unknown>, signal: AbortSignal, index: number): Promise<unknown>
  /** The status list after any change, already copied for the renderer. */
  onProgress(subagents: readonly SubagentInfo[]): void
}

/** Running helpers by `${callId}:${index}`, so one can be stopped without its siblings. */
const running = new Map<string, AbortController>()

/** Stop one helper. The `delegate` call itself keeps running until its other helpers finish. */
export function stopSubagent(callId: string, index: number): void {
  running.get(`${callId}:${index}`)?.abort()
}

export async function runSubagents(deps: SubagentRuntimeDeps): Promise<{ text: string; subagents: SubagentInfo[] }> {
  const state: SubagentInfo[] = deps.tasks.map((task) => ({ name: task.name, status: 'queued', steps: 0 }))
  const answers: string[] = deps.tasks.map(() => '')
  const report = (): void => deps.onProgress(state.map((entry) => ({ ...entry })))
  report()

  const runOne = async (index: number): Promise<void> => {
    const helper = state[index]!
    const task = deps.tasks[index]!
    const key = `${deps.callId}:${index}`
    const controller = new AbortController()
    const abortFromParent = (): void => controller.abort()
    deps.signal?.addEventListener('abort', abortFromParent)
    if (deps.signal?.aborted === true) controller.abort()
    running.set(key, controller)
    try {
      if (controller.signal.aborted) {
        helper.status = 'stopped'
        return
      }
      helper.status = 'running'
      report()
      const history: StoredWireMessage[] = [{ role: 'user', content: task.prompt }]
      let answer = ''
      for (let round = 0; round < SUBAGENT_MAX_TURNS; round += 1) {
        if (controller.signal.aborted) break
        const turn = await deps.turn({
          history,
          conversationId: `subagent:${deps.callId}:${index}`,
          signal: controller.signal,
          onText: () => undefined
        })
        if (turn.content.trim() !== '') answer = turn.content.trim()
        if (turn.toolCalls.length === 0) break
        history.push({
          role: 'assistant',
          content: turn.content,
          toolCalls: turn.toolCalls.map((call) => ({
            id: call.id,
            name: call.name,
            arguments: call.arguments || '{}'
          }))
        })
        for (const call of turn.toolCalls) {
          if (controller.signal.aborted) break
          helper.steps += 1
          helper.step = call.name
          const args = parseArguments(call.arguments)
          const target = targetOf(args)
          if (target === undefined) delete helper.stepTarget
          else helper.stepTarget = target
          report()
          try {
            const result = await deps.execute(call.name, args, controller.signal, index)
            history.push({ role: 'tool', toolCallId: call.id, content: JSON.stringify(result) })
          } catch (error) {
            history.push({
              role: 'tool',
              toolCallId: call.id,
              content: JSON.stringify({ error: error instanceof Error ? error.message : String(error) })
            })
          }
        }
      }
      if (controller.signal.aborted) helper.status = 'stopped'
      else {
        helper.status = answer === '' ? 'failed' : 'done'
        if (answer === '') helper.summary = 'It finished without an answer.'
      }
      answers[index] = answer
      if (answer !== '' && helper.status === 'done') helper.summary = helperSummary(answer)
    } catch (error) {
      helper.status = controller.signal.aborted ? 'stopped' : 'failed'
      helper.summary = error instanceof Error ? error.message : String(error)
    } finally {
      deps.signal?.removeEventListener('abort', abortFromParent)
      running.delete(key)
      delete helper.step
      delete helper.stepTarget
      report()
    }
  }

  let next = 0
  await Promise.all(
    Array.from({ length: helperWorkers(deps.tasks.length) }, async () => {
      while (next < deps.tasks.length) {
        const index = next
        next += 1
        await runOne(index)
      }
    })
  )

  const done = state.filter((entry) => entry.status === 'done').length
  const body = deps.tasks
    .map((task, index) => {
      const helper = state[index]!
      return `## ${task.name} (${helper.status})\n${answers[index] || helper.summary || 'No findings.'}`
    })
    .join('\n\n')
  return { text: `${done} of ${deps.tasks.length} helpers finished.\n\n${body}`, subagents: state }
}

function parseArguments(input: string): Record<string, unknown> {
  if (input.trim() === '') return {}
  try {
    const parsed: unknown = JSON.parse(input)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    return parsed as Record<string, unknown>
  } catch {
    return {}
  }
}

function targetOf(args: Record<string, unknown>): string | undefined {
  const value = args['url'] ?? args['query'] ?? args['name'] ?? args['tabId']
  if (typeof value !== 'string' && typeof value !== 'number') return undefined
  const text = String(value).trim()
  if (text === '') return undefined
  return text.length > 120 ? `${text.slice(0, 119)}…` : text
}
