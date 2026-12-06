/**
 * Helpers the agent may hand independent pieces of a task to.
 *
 * The shape is deliberately small: four tasks per call, three at a time, and a status line per helper.
 * A helper is a fresh conversation with no memory of the main chat, so each prompt has to stand alone;
 * that is a property of the prompt, not something this module can repair later.
 */
export type SubagentStatus = 'queued' | 'running' | 'done' | 'failed' | 'stopped'

export interface SubagentInfo {
  name: string
  status: SubagentStatus
  /** Tool steps it has taken. */
  steps: number
  step?: string
  stepTarget?: string
  /** Its first finding line once it is done, or the failure. */
  summary?: string
}

/** What one `delegate` call carries, as the UI reads it. `callId` is what a stop names. */
export interface SubagentDetails {
  callId: string
  subagents: SubagentInfo[]
}

export interface SubagentTask {
  name: string
  prompt: string
}

/** Helpers one call may start, at once, and the rounds one helper may take before it must report. */
export const MAX_SUBAGENT_TASKS = 4
export const SUBAGENT_CONCURRENCY = 3
export const SUBAGENT_MAX_TURNS = 10

/**
 * The tasks a model asked for, trimmed to the limits. A malformed entry is dropped rather than turned
 * into a helper with an empty prompt: nobody would be there to answer its question.
 */
export function normalizeTasks(value: unknown): SubagentTask[] {
  if (!Array.isArray(value)) return []
  const tasks: SubagentTask[] = []
  for (const entry of value) {
    if (tasks.length >= MAX_SUBAGENT_TASKS) break
    if (typeof entry !== 'object' || entry === null) continue
    const record = entry as Record<string, unknown>
    const name = typeof record['name'] === 'string' ? record['name'].trim() : ''
    const prompt = typeof record['prompt'] === 'string' ? record['prompt'].trim() : ''
    if (prompt === '') continue
    tasks.push({ name: (name || `Helper ${tasks.length + 1}`).slice(0, 60), prompt })
  }
  return tasks
}

/** How many helpers run at once for `count` tasks. */
export function helperWorkers(count: number): number {
  return Math.max(0, Math.min(SUBAGENT_CONCURRENCY, count))
}

/** The first useful line of a helper's answer: what the panel shows under its name. */
export function helperSummary(text: string): string {
  const line =
    text
      .split('\n')
      .map((entry) => entry.replace(/^[#>*\-\s]+/, '').trim())
      .find((entry) => entry !== '') ?? ''
  return line.length > 140 ? `${line.slice(0, 139)}…` : line
}

/** Read what a tool message carries, refusing anything that is not the shape the panel draws. */
export function subagentsOf(details: unknown): SubagentDetails | null {
  if (typeof details !== 'object' || details === null) return null
  const record = details as Record<string, unknown>
  const callId = record['callId']
  const list = record['subagents']
  if (typeof callId !== 'string' || !Array.isArray(list)) return null
  const subagents: SubagentInfo[] = []
  for (const entry of list) {
    if (typeof entry !== 'object' || entry === null) continue
    const item = entry as Record<string, unknown>
    const status = item['status']
    if (
      typeof item['name'] !== 'string' ||
      (status !== 'queued' && status !== 'running' && status !== 'done' && status !== 'failed' && status !== 'stopped')
    ) {
      continue
    }
    subagents.push({
      name: item['name'],
      status,
      steps: typeof item['steps'] === 'number' ? item['steps'] : 0,
      ...(typeof item['step'] === 'string' ? { step: item['step'] } : {}),
      ...(typeof item['stepTarget'] === 'string' ? { stepTarget: item['stepTarget'] } : {}),
      ...(typeof item['summary'] === 'string' ? { summary: item['summary'] } : {})
    })
  }
  return { callId, subagents }
}
