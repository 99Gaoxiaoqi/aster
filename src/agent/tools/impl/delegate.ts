/**
 * The two tools that are not one call into the browser: `delegate` (helpers) and `replay_skill`
 * (a saved procedure, step by step).
 *
 * Moved out of `agent/index.ts` (2026-12-12, #106, knife 3). What they borrow arrives as a port
 * instead of being read from module state, and one member of that port is the point of the shape:
 * **`executeTool` is passed in, not imported.** `executeTool` calls `runDelegate`, and a helper's
 * calls come back through `executeTool`; importing it would make the two modules import each other.
 * Passing it also says out loud what was implicit: the tool set a helper may use is decided by the
 * dispatcher, and a helper reaches nothing the dispatcher would not give it.
 */
import { modelInfoOf, resolveJobSelection, type EngineInfo, type EngineSelection } from '../../../shared/engines'
import { negotiateEffort } from '../../../shared/effort'
import { normalizeTasks, type SubagentInfo } from '../../../shared/agent-subagents'
import { MAX_TRANSCRIPT_CHARS } from '../../context-budget'
import { parseSkill, type StepTarget } from '../../../main/skill-recorder'
import { matchRef, type MatchNode } from '../../skill-target'
import { replaySkill, type ReplayOutcome } from '../../skill-replay'
import type { runSubagents as runSubagentsFn } from '../../subagents'
import type { AgentEngine } from '../../engines/contract'
import type { ToolFunction } from '../definitions'

/** What `delegate` needs from the process it runs in. Getters, because every one of them changes. */
export interface DelegatePort {
  offeredTools(): readonly ToolFunction[]
  executeTool(name: string, args: Record<string, unknown>, context?: ToolContext): Promise<unknown>
  engineCatalog(): readonly EngineInfo[]
  selection(): EngineSelection | null
  subagentModel(): { engineId: string; model: string } | null
  engines(): ReadonlyMap<string, AgentEngine>
  // Injected for the same reason executeTool is: it spawns real engines, and a test cannot have one.
  runSubagents: typeof runSubagentsFn
}

/** What `replay_skill` needs: one file to read, one dispatch to act through. */
export interface ReplayPort {
  readSkill(name: string): Promise<string>
  browserCall(method: string, args: unknown): Promise<unknown>
}

/**
 * What a tool call may report back while it runs: the stop signal, the call's id (a helper stop names
 * it), and a progress sink. Absent for the call sites that only need an answer.
 */
export interface ToolContext {
  signal?: AbortSignal
  callId?: string
  helper?: boolean
  onProgress?: (subagents: readonly SubagentInfo[]) => void
}

export const HELPER_TOOLS = new Set([
  'fetch_page',
  'web_search',
  'list_tabs',
  'read_tab',
  'screenshot_tab',
  'open_tab',
  'navigate_tab',
  'close_tab',
  'list_skills',
  'read_skill'
])

export const HELPER_SYSTEM = `You are a helper of Aster, a browser agent. The main agent gave you one task; do it on your own and report back to it, not to the user.

- Read pages with fetch_page (by URL, no tab), and search with web_search when you have it. Open a tab (open_tab, then read_tab or screenshot_tab) only to interact with a site, for a page that needs the user's sign-in or shows nothing without its scripts, or to see its layout - never one tab per search result - and close it when you are done. Your tabs are in the background; leave the user's own tabs alone.
- Be thorough but focused. Do not ask questions: nobody will answer. If something cannot be done, say what you found and what stopped you.
- End with your findings: concise, concrete (names, numbers, dates), with the pages you used (title and URL).`

/** One `delegate` call: choose the helpers' model, run them, and return their combined findings. */
export async function runDelegate(
  args: Record<string, unknown>,
  context: ToolContext | undefined,
  port: DelegatePort
): Promise<unknown> {
  const tasks = normalizeTasks(args.tasks)
  if (tasks.length === 0) throw new Error('delegate needs at least one task with a prompt.')
  const job = resolveJobSelection(
    port.engineCatalog(),
    port.selection(),
    port.subagentModel() ?? { engineId: '', model: '' }
  )
  if (!job) throw new Error('The selected engine is not available.')
  const engine = port.engines().get(job.engineId)
  if (!engine) throw new Error('The selected engine is not available.')
  const modelInfo = modelInfoOf(port.engineCatalog(), job)
  const effort = negotiateEffort(null, modelInfo?.effortLevels ?? []).effort
  const tools = port.offeredTools()
    .filter((tool) => HELPER_TOOLS.has(tool.name))
    .map((tool) => ({ name: tool.name, description: tool.description, parameters: tool.parameters }))
  const callId = context?.callId ?? `delegate-${Date.now()}`
  const outcome = await port.runSubagents({
    tasks,
    callId,
    ...(context?.signal === undefined ? {} : { signal: context.signal }),
    systemPrompt: HELPER_SYSTEM,
    tools,
    turn: (turn) =>
      engine.completeTurn({
        history: turn.history,
        systemPrompt: HELPER_SYSTEM,
        tools,
        model: job.model,
        conversationId: turn.conversationId,
        effort,
        budgetTokens: 40_000,
        budgetChars: MAX_TRANSCRIPT_CHARS,
        signal: turn.signal,
        onText: turn.onText
      }),
    execute: (name, toolArgs, signal, index) => {
      // Each helper's tabs are their own group, so the user can tell whose background work is whose.
      const group = `Helper · ${tasks[index]?.name ?? index + 1}`
      const scoped = name === 'open_tab' ? { ...toolArgs, group } : toolArgs
      return port.executeTool(name, scoped, { signal, callId, helper: true })
    },
    onProgress: (subagents) => context?.onProgress?.(subagents)
  })
  return { content: outcome.text }
}

/**
 * Run a recorded skill: one step at a time, through the same browser dispatch every other tool uses.
 *
 * The executor itself is pure (see `skill-replay.ts`); what is wired here is the three ports. Each step
 * becomes a real `act` or `navigate_tab` call, so the approval card, the risk probe, the repeat window and the
 * write-ownership rule all apply exactly as they do when the model calls `act` itself. A second execution path
 * in main would be a second set of rules, which is the thing this shape is here to prevent.
 */
export async function runSkillReplay(args: Record<string, unknown>, port: ReplayPort): Promise<unknown> {
  const name = String(args.name ?? '')
  if (name === '') throw new Error('replay_skill needs the name of a saved skill.')
  const steps = parseSkill(await port.readSkill(name))
  if (steps === null || steps.length === 0) {
    throw new Error(`The skill "${name}" has no replay block, or its block has no steps.`)
  }
  // The tab the replay works in. A caller may name one; otherwise the first `go` opens an agent tab, which is
  // also what keeps a recorded click off a tab the person is using.
  let tabId = typeof args.tabId === 'number' ? args.tabId : null

  /** Observe the tab and turn a recorded target into one live reference, or say why not. */
  const resolve = async (
    target: StepTarget
  ): Promise<{ ok: true; ref: string; basis: string } | { ok: false; reason: string }> => {
    if (tabId === null) return { ok: false, reason: 'the replay has no tab to look in' }
    const answer = (await port.browserCall('observe', { tabId })) as { nodes?: readonly MatchNode[] } | null
    const matched = matchRef(target, answer?.nodes ?? [])
    return matched.ok ? { ok: true, ref: matched.ref, basis: matched.basis } : { ok: false, reason: matched.reason }
  }

  return replaySkill(steps, {
    act: async (request) => {
      if (tabId === null) throw new Error('the replay has no tab to act in: its first step must be a go step')
      if (request.action === 'navigate') throw new Error('a replay navigates through its own port, not through act')
      const first = await resolve(request.target)
      // Stopping is the answer: a receipt that says "the control is gone" is useful, one that clicks a lookalike
      // is not. Nothing was dispatched, so the outcome says so rather than borrowing a run-time failure.
      if (!first.ok) {
        return { effect: 'unknown', delivery: 'dispatched', controlState: 'unverified', basis: 'none', problem: first.reason }
      }
      try {
        const outcome = (await port.browserCall('act', { ...request, tabId, ref: first.ref })) as ReplayOutcome
        return { ...outcome, basis: first.basis }
      } catch (error) {
        // One retry only: the page may have re-rendered between observe and act. A second failure stops the
        // replay, because a replay looping on a moving page reads to the person as "stuck".
        const again = await resolve(request.target)
        if (!again.ok) throw error
        const outcome = (await port.browserCall('act', { ...request, tabId, ref: again.ref })) as ReplayOutcome
        return { ...outcome, basis: again.basis }
      }
    },
    navigate: async (url) => {
      if (tabId === null) {
        const opened = (await port.browserCall('open_tab', { url, agent: true })) as { id?: number; url?: string } | null
        if (typeof opened?.id === 'number') tabId = opened.id
        return { url: typeof opened?.url === 'string' ? opened.url : null }
      }
      const tab = (await port.browserCall('navigate_tab', { tabId, url })) as { url?: string } | null
      return { url: typeof tab?.url === 'string' ? tab.url : null }
    },
    // A password step stops here rather than guessing. The module refuses to type the placeholder, and asking
    // the person for the real value needs a card that can carry an answer; `confirm_action` returns a decision,
    // so that question is its own change. Until it lands, a skill with a password step stops at that step and
    // says so - which is the safe half of the behaviour, and never the placeholder typed into a login form.
    askSecret: async () => null
  })
}
