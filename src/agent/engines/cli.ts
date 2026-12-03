/**
 * The coding-agent runners: Claude Code and Codex, driven as child processes.
 *
 * These agents have their own tool loop, their own model catalog and their own sign-in. What Aster
 * adds is its tabs: the CLI gets an MCP config whose server is Aster's browser-tool endpoint, so
 * `read_tab` and friends are its tools. Aster's conversation then receives one final answer - the
 * CLI's tool calls happen inside it, and are not returned as `toolCalls` (there is no second loop to
 * return them to).
 *
 * Sessions are per conversation. The first turn opens a session with an id Aster chooses, later
 * turns `--resume` it, so the CLI keeps the context it built (including its tool results) instead of
 * being re-read the transcript every message. Where a session cannot be resumed - it was pruned, a
 * different CLI was used in between, the CLI was reinstalled - the turn falls back to a fresh session
 * fed the full transcript. The fallback is one retry, and it is what makes "the chat still works"
 * true rather than a promise.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CLAUDE_ENGINE } from '../../shared/engines'
import type { EngineModelInfo } from '../../shared/engines'
import type { StoredWireMessage } from '../chat-store'
import type { AgentEngine, EngineTurnRequest, EngineTurnResult, ToolFunctionSpec } from '../engine'
import type { ToolEndpoint, ToolEndpointHost } from '../tool-endpoint'
import { startToolEndpoint } from '../tool-endpoint'

export interface CliRuntime {
  id: string
  /** The resolved executable; absent means the engine was built without a detection result. */
  command?: string
  /** What this command's model flag accepts, as detected. */
  models: readonly EngineModelInfo[]
}

export interface CliEngineHost extends ToolEndpointHost {
  /** Where MCP config files are written. */
  runtimeDirectory: string
  /** The compiled `mcp-bridge.js` the CLI spawns. */
  bridgePath: string
  /** The Electron binary, run with `ELECTRON_RUN_AS_NODE=1` as the bridge's node. */
  execPath: string
  platform?: NodeJS.Platform
}

interface CliEvent {
  type?: string
  subtype?: string
  result?: unknown
  is_error?: boolean
  session_id?: string
  thread_id?: string
  message?: { content?: Array<{ type?: string; text?: string }> }
  item?: { type?: string; text?: string }
  msg?: { type?: string; message?: string }
  event?: { type?: string; delta?: { type?: string; text?: string } }
}

const sessionKey = (engineId: string, conversationId: string): string => `${engineId}\u0000${conversationId}`

const sessions = new Map<string, string>()

let endpoint: Promise<ToolEndpoint> | null = null

const toolEndpointFor = (host: ToolEndpointHost): Promise<ToolEndpoint> => {
  endpoint ??= startToolEndpoint(host)
  return endpoint
}

/** What a CLI receives when it has no session yet: the whole conversation, roles spelled out. */
export const transcriptPrompt = (history: readonly StoredWireMessage[]): string =>
  history
    .map((entry) => {
      if (entry.role === 'user') {
        const images = entry.images?.length ? `\n(${entry.images.length} image(s) attached by the user)` : ''
        return `USER:\n${entry.content}${images}`
      }
      if (entry.role === 'assistant') {
        const calls = entry.toolCalls?.length
          ? `\n(tool calls: ${entry.toolCalls.map((call) => call.name).join(', ')})`
          : ''
        return `ASSISTANT:\n${entry.content}${calls}`
      }
      return `TOOL RESULT:\n${entry.content}`
    })
    .join('\n\n')

/** The newest user message, for a session that already has the rest. */
export const latestUserPrompt = (history: readonly StoredWireMessage[]): string => {
  for (let index = history.length - 1; index >= 0; index -= 1) {
    const entry = history[index]
    if (entry?.role === 'user') {
      const images = entry.images?.length ? `\n(${entry.images.length} image(s) attached by the user)` : ''
      return `${entry.content}${images}`
    }
  }
  return transcriptPrompt(history)
}

const mcpConfigFor = async (
  engineId: string,
  host: CliEngineHost,
  tool: ToolEndpoint
): Promise<string> => {
  const directory = join(host.runtimeDirectory, 'cli')
  await mkdir(directory, { recursive: true })
  const file = join(directory, `mcp-${engineId}.json`)
  const config = {
    mcpServers: {
      aster: {
        command: host.execPath,
        args: [host.bridgePath, '--url', tool.url, '--token', tool.token],
        env: { ELECTRON_RUN_AS_NODE: '1' }
      }
    }
  }
  await writeFile(file, `${JSON.stringify(config, null, 2)}\n`, 'utf8')
  return file
}

/** A TOML basic string, for the `-c key=value` overrides Codex reads. */
const tomlString = (value: string): string => `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`

const codexMcpArgs = (host: CliEngineHost, tool: ToolEndpoint): string[] => [
  '-c',
  `mcp_servers.aster.command=${tomlString(host.execPath)}`,
  '-c',
  `mcp_servers.aster.args=[${[host.bridgePath, '--url', tool.url, '--token', tool.token]
    .map(tomlString)
    .join(',')}]`,
  '-c',
  'mcp_servers.aster.env={ELECTRON_RUN_AS_NODE="1"}'
]

/** Metadata both CLIs write before the answer: ids we keep, events we ignore. */
const textOfAssistant = (event: CliEvent): string =>
  (event.message?.content ?? [])
    .filter((block) => block.type === 'text' && typeof block.text === 'string')
    .map((block) => block.text)
    .join('')

const quotedForShell = (argument: string): string => `"${argument.replace(/"/g, '\\"')}"`

/**
 * A command line for a `.cmd` shim. Windows cannot execute a batch file directly, and Node's
 * `shell: true` joins the argument array itself without quoting - so the line is built here, where
 * every part is known to be one argument.
 */
const launch = (
  command: string,
  args: readonly string[],
  platform: NodeJS.Platform
): ChildProcess => {
  if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(command)) {
    const line = [command, ...args].map(quotedForShell).join(' ')
    return spawn(process.env.ComSpec ?? 'cmd.exe', ['/d', '/s', '/c', line], { windowsHide: true })
  }
  return spawn(command, [...args], { windowsHide: true })
}

interface CliRunOutcome {
  text: string
  sessionId?: string
}

const runOnce = async (
  runtime: CliRuntime,
  host: CliEngineHost,
  request: EngineTurnRequest,
  prompt: string,
  sessionId: string | undefined,
  freshSessionId: string
): Promise<CliRunOutcome> => {
  const command = runtime.command
  if (command === undefined) throw new Error('This engine has no command to run.')
  const tool = await toolEndpointFor(host)
  const isClaude = runtime.id === CLAUDE_ENGINE
  const args: string[] = []
  if (isClaude) {
    const config = await mcpConfigFor(runtime.id, host, tool)
    args.push(
      '-p',
      '--output-format',
      'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--mcp-config',
      config,
      '--strict-mcp-config',
      '--allowedTools',
      request.tools.map((toolSpec: ToolFunctionSpec) => `mcp__aster__${toolSpec.name}`).join(' '),
      '--append-system-prompt',
      request.systemPrompt
    )
    // "Default" means the CLI's own configured model; `--model default` is an id the provider does not
    // know, so the flag is omitted rather than filled with a placeholder.
    if (request.model !== 'default') args.push('--model', request.model)
    args.push(...(sessionId === undefined ? ['--session-id', freshSessionId] : ['--resume', sessionId]))
  } else {
    // `codex exec` for a first turn; `codex exec resume <id>` continues a thread. Options that
    // configure the run sit before the subcommand's id, which is the order its CLI parses.
    args.push('exec')
    if (sessionId !== undefined) args.push('resume')
    args.push('--json', '--skip-git-repo-check', ...codexMcpArgs(host, tool))
    if (request.model !== 'default') args.push('--model', request.model)
    if (sessionId !== undefined) args.push(sessionId)
    args.push(prompt)
  }

  const child = launch(command, args, host.platform ?? process.platform)
  const { promise, resolve, reject } = Promise.withResolvers<CliRunOutcome>()
  let streamed = false
  let accumulated = ''
  let final: string | undefined
  let cliError: string | undefined
  let keptSession: string | undefined
  let stderr = ''
  let aborted = false

  const finish = (error?: Error): void => {
    request.signal.removeEventListener('abort', onAbort)
    if (error !== undefined) reject(error)
    else resolve({ text: (final ?? accumulated).trim(), ...(keptSession ? { sessionId: keptSession } : {}) })
  }
  const onAbort = (): void => {
    aborted = true
    child.kill()
  }
  if (request.signal.aborted) onAbort()
  else request.signal.addEventListener('abort', onAbort, { once: true })

  let buffer = ''
  child.stdout?.setEncoding('utf8')
  child.stdout?.on('data', (chunk: string) => {
    buffer += chunk
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      newline = buffer.indexOf('\n')
      if (line === '') continue
      let event: CliEvent
      try {
        event = JSON.parse(line) as CliEvent
      } catch {
        continue
      }
      if (typeof event.session_id === 'string') keptSession = event.session_id
      if (typeof event.thread_id === 'string') keptSession = event.thread_id
      if (isClaude) {
        if (event.type === 'stream_event' && event.event?.type === 'content_block_delta') {
          const delta = event.event.delta
          if (delta?.type === 'text_delta' && typeof delta.text === 'string' && delta.text !== '') {
            streamed = true
            accumulated += delta.text
            request.onText(delta.text)
          }
        } else if (event.type === 'assistant' && !streamed) {
          accumulated += textOfAssistant(event)
        } else if (event.type === 'result') {
          if (event.is_error === true) {
            cliError = typeof event.result === 'string' ? event.result : 'The CLI reported an error.'
          } else if (typeof event.result === 'string') {
            final = event.result
          }
        }
      } else if (event.type === 'item.completed' && event.item?.type === 'agent_message') {
        accumulated += event.item.text ?? ''
      } else if (event.msg?.type === 'agent_message') {
        accumulated += event.msg.message ?? ''
      }
    }
  })
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (chunk: string) => {
    stderr += chunk
  })
  child.on('error', (error) => finish(error))
  child.on('close', (code) => {
    if (aborted || request.signal.aborted) {
      finish(new Error('Stopped by the user.'))
      return
    }
    if (cliError !== undefined) {
      finish(new Error(cliError))
      return
    }
    if (code !== 0 && final === undefined && accumulated.trim() === '') {
      finish(new Error(`The ${runtime.id} command exited with code ${String(code)}. ${stderr.trim().slice(-1_500)}`))
      return
    }
    // A streamed answer has already reached the panel; the final text is what the transcript keeps.
    if (!streamed && final === undefined && accumulated.trim() !== '') request.onText(accumulated)
    finish()
  })
  // The prompt goes over stdin: `-p` without a positional reads it, and stdin has no command-line
  // length limit or quoting rules to fight on Windows.
  child.stdin?.on('error', () => undefined)
  child.stdin?.end(prompt)
  return promise
}

const isMissingSession = (error: unknown): boolean =>
  error instanceof Error && /no conversation found|session .*not found|could not find session|thread .*not found/i.test(error.message)

export const createCliEngine = (runtime: CliRuntime, host: CliEngineHost): AgentEngine => ({
  id: runtime.id,
  listModels: async () => runtime.models,
  completeTurn: async (request: EngineTurnRequest): Promise<EngineTurnResult> => {
    const startedAt = Date.now()
    const key = sessionKey(runtime.id, request.conversationId)
    const kept = sessions.get(key)
    const prompt = kept === undefined ? transcriptPrompt(request.history) : latestUserPrompt(request.history)
    let outcome: CliRunOutcome
    try {
      outcome = await runOnce(runtime, host, request, prompt, kept, randomUUID())
    } catch (error) {
      // The stored session is gone (pruned, reinstalled, or it was another CLI's). One fresh session
      // with the transcript is the recovery; anything else is the real failure.
      if (kept === undefined || !isMissingSession(error)) throw error
      sessions.delete(key)
      outcome = await runOnce(runtime, host, request, transcriptPrompt(request.history), undefined, randomUUID())
    }
    if (outcome.sessionId !== undefined) sessions.set(key, outcome.sessionId)
    return { content: outcome.text, toolCalls: [], startedAt }
  }
})

/** Forget a conversation's CLI session (a chat deleted, or its engine changed away and back). */
export const forgetCliSession = (engineId: string, conversationId: string): void => {
  sessions.delete(sessionKey(engineId, conversationId))
}
