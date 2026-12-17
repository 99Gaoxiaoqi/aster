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
 * being re-read the transcript every message. The host's optional `nativeSessions` store persists
 * that id beside the chat record, so a fresh process can resume it after an app restart; the
 * in-memory map is only a cache. Where a session cannot be resumed - it was pruned, a different CLI
 * was used in between, the CLI was reinstalled - the turn forgets that id and falls back to a fresh
 * session fed the full transcript. The fallback is one retry, and it is what makes "the chat still
 * works" true rather than a promise.
 */
import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CLAUDE_ENGINE } from '../../shared/engines'
import type { EngineModelInfo } from '../../shared/engines'
import type { StoredWireMessage } from '../chat-store'
import type { AgentEngine, CliNativeSessionStore, EngineTurnRequest, EngineTurnResult, ToolFunctionSpec } from './contract'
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
  /** Optional durable storage for CLI-native conversation ids. */
  nativeSessions?: CliNativeSessionStore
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

/** What the CLI sees in place of an attachment: the CLI runner cannot carry image bytes. */
const omittedImages = (count: number): string =>
  `\n[${count} image(s) omitted: this CLI runner cannot receive image data. Do not describe their contents.]`

/** What a CLI receives when it has no session yet: the whole conversation, roles spelled out. */
export const transcriptPrompt = (history: readonly StoredWireMessage[]): string =>
  history
    .map((entry) => {
      if (entry.role === 'user') {
        const images = entry.images?.length ? omittedImages(entry.images.length) : ''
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
      const images = entry.images?.length ? omittedImages(entry.images.length) : ''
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

/**
 * The system prompt on disk, for `--append-system-prompt-file`.
 *
 * A command line cannot carry newlines on Windows: `cmd.exe` ends its parse at the first one, so a
 * multi-paragraph prompt passed as an argument would silently become its first line. A file has no
 * such limit, and it also keeps user-controlled skill text out of the shell entirely.
 */
const systemPromptFileFor = async (engineId: string, host: CliEngineHost, prompt: string): Promise<string> => {
  const directory = join(host.runtimeDirectory, 'cli')
  await mkdir(directory, { recursive: true })
  const file = join(directory, `system-${engineId}.md`)
  await writeFile(file, prompt, 'utf8')
  return file
}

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

/**
 * A single argument as `cmd.exe` will parse it, following the algorithm cross-spawn uses (which in
 * turn follows qntm.org/cmd): quote it, escape the quotes `CommandLineToArgvW` inside the shim will
 * parse, then caret-escape every character `cmd` treats as syntax. `%` is in that set because
 * variable expansion happens even inside double quotes; escaping it is what keeps `%VAR%` in a
 * prompt from being replaced by the environment.
 */
export const quoteCmdArgument = (argument: string): string => {
  let value = argument.replace(/(\\*)"/g, '$1$1\\"')
  value = value.replace(/(\\*)$/, '$1$1')
  return `"${value}"`.replace(/([()\][%!^"`<>&|;, *?])/g, '^$1')
}

/** The command itself: quoted (its path may contain spaces), then caret-escaped as one token. */
const quoteCmdCommand = (command: string): string => `"${command}"`.replace(/([()\][%!^"`<>&|;, *?])/g, '^$1')

/**
 * The command line handed to `cmd.exe /d /s /c`.
 *
 * The extra outer pair of quotes is not decoration: `/s` strips exactly the first and last quote of
 * its argument, so without it the first argument's closing quote would be removed instead. Newlines
 * cannot travel through a command line at all; callers keep them out of `argv` (the prompt goes over
 * stdin, the system prompt through a file).
 */
export const windowsCommandLine = (command: string, args: readonly string[]): string => {
  const line = [quoteCmdCommand(command), ...args.map(quoteCmdArgument)].join(' ')
  return `"${line}"`
}

export interface LaunchPlan {
  command: string
  args: string[]
  /** `cmd.exe` receives one pre-built line, so Node must not re-quote it. */
  windowsVerbatimArguments?: boolean
  windowsHide: true
  /** POSIX runs the child in its own process group so a stop can end the whole tree. */
  detached?: boolean
}

export const launchPlan = (
  command: string,
  args: readonly string[],
  platform: NodeJS.Platform
): LaunchPlan => {
  if (platform === 'win32' && /\.(?:cmd|bat)$/i.test(command)) {
    return {
      command: process.env.ComSpec ?? 'cmd.exe',
      args: ['/d', '/s', '/c', windowsCommandLine(command, args)],
      windowsVerbatimArguments: true,
      windowsHide: true
    }
  }
  return {
    command,
    args: [...args],
    windowsHide: true,
    ...(platform === 'win32' ? {} : { detached: true })
  }
}

export type CliLauncher = (
  command: string,
  args: readonly string[],
  options: { windowsHide: true; windowsVerbatimArguments?: boolean; detached?: boolean }
) => ChildProcess

const defaultLauncher: CliLauncher = (command, args, options) => spawn(command, [...args], options)

/**
 * End the process tree, not just the shim.
 *
 * `child.kill()` on Windows reaches the `cmd.exe` wrapper and leaves the CLI (and the MCP bridge the
 * CLI spawned) behind; on POSIX the child is in its own process group, so a negative pid reaches its
 * descendants. `taskkill /T` is the Windows equivalent. Failure here is not thrown: the stop path
 * has a give-up timer that settles the turn either way.
 */
export const terminateProcessTree = (
  child: ChildProcess,
  platform: NodeJS.Platform = process.platform,
  runner: (command: string, args: readonly string[]) => unknown = (command, args) =>
    spawn(command, [...args], { windowsHide: true, stdio: 'ignore' })
): void => {
  const pid = child.pid
  if (pid === undefined) {
    child.kill()
    return
  }
  try {
    if (platform === 'win32') {
      runner('taskkill', ['/pid', String(pid), '/T', '/F'])
    } else {
      process.kill(-pid, 'SIGTERM')
    }
  } catch {
    try {
      child.kill()
    } catch {
      // Already gone.
    }
  }
}

const forceKillProcessTree = (
  child: ChildProcess,
  platform: NodeJS.Platform = process.platform,
  runner: (command: string, args: readonly string[]) => unknown = (command, args) =>
    spawn(command, [...args], { windowsHide: true, stdio: 'ignore' })
): void => {
  const pid = child.pid
  try {
    if (platform === 'win32') {
      if (pid !== undefined) runner('taskkill', ['/pid', String(pid), '/T', '/F'])
    } else if (pid !== undefined) {
      process.kill(-pid, 'SIGKILL')
    }
  } catch {
    // The tree is already gone; the give-up timer finishes the turn.
  }
}

/** How long a killed tree has to produce `close` before SIGKILL, and before the turn settles anyway. */
export const ABORT_GRACE_MS = 1_500
export const ABORT_GIVE_UP_MS = 5_000

interface CliRunOutcome {
  text: string
  sessionId?: string
}

export interface CliEngineOptions {
  /** Process seam for tests: production uses `spawn`. */
  launch?: CliLauncher
  terminate?: (child: ChildProcess, platform: NodeJS.Platform) => void
  forceTerminate?: (child: ChildProcess, platform: NodeJS.Platform) => void
  /** Test seam: the endpoint starts a real loopback server, which a parsing test does not need. */
  endpoint?: () => Promise<ToolEndpoint>
  abortGraceMs?: number
  abortGiveUpMs?: number
}

const runOnce = async (
  runtime: CliRuntime,
  host: CliEngineHost,
  request: EngineTurnRequest,
  prompt: string,
  sessionId: string | undefined,
  freshSessionId: string,
  options: CliEngineOptions
): Promise<CliRunOutcome> => {
  const command = runtime.command
  if (command === undefined) throw new Error('This engine has no command to run.')
  // Defence in depth behind the conversation's check: a turn must not reach a CLI child and then
  // quietly become "an image was omitted". No spawn, no endpoint, no degraded prompt - an error the
  // caller shows to the user.
  const images = request.history.reduce(
    (count, entry) => count + (entry.role === 'user' ? entry.images?.length ?? 0 : 0),
    0
  )
  if (images > 0) {
    throw new Error(
      `The ${runtime.id} runner does not support image input (${images} attached). Remove the images or switch this conversation to Direct or pi.`
    )
  }
  const tool = await (options.endpoint ?? (() => toolEndpointFor(host)))()
  const isClaude = runtime.id === CLAUDE_ENGINE
  const platform = host.platform ?? process.platform
  const args: string[] = []
  if (isClaude) {
    const config = await mcpConfigFor(runtime.id, host, tool)
    const systemPrompt = await systemPromptFileFor(runtime.id, host, request.systemPrompt)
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
      '--append-system-prompt-file',
      systemPrompt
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
    // `-` reads the prompt from stdin, exactly like Claude's bare `-p`. The prompt never enters
    // `argv`, so no amount of quotes, `&` or `%VAR%` in it can change the command line - and its
    // newlines survive, which a Windows command line would have cut at the first one.
    args.push('-')
  }

  // The endpoint - not this process's tool list - decides what a CLI may execute. Open for the
  // duration of this turn, closed again before the turn is reported done.
  host.setAllowedTools(request.tools.map((toolSpec) => toolSpec.name))
  const plan = launchPlan(command, args, platform)
  let child: ChildProcess
  try {
    child = (options.launch ?? defaultLauncher)(plan.command, plan.args, plan)
  } catch (error) {
    host.setAllowedTools([])
    throw error
  }
  const terminate = options.terminate ?? terminateProcessTree
  const forceTerminate = options.forceTerminate ?? forceKillProcessTree
  const { promise, resolve, reject } = Promise.withResolvers<CliRunOutcome>()
  let streamed = false
  let accumulated = ''
  let final: string | undefined
  let cliError: string | undefined
  let keptSession: string | undefined
  let stderr = ''
  let aborted = false
  let settled = false
  let graceTimer: NodeJS.Timeout | undefined
  let giveUpTimer: NodeJS.Timeout | undefined

  const finish = (error?: Error): void => {
    if (settled) return
    settled = true
    request.signal.removeEventListener('abort', onAbort)
    clearTimeout(graceTimer)
    clearTimeout(giveUpTimer)
    host.setAllowedTools([])
    if (error !== undefined) reject(error)
    else resolve({ text: (final ?? accumulated).trim(), ...(keptSession ? { sessionId: keptSession } : {}) })
  }
  const onAbort = (): void => {
    aborted = true
    terminate(child, platform)
    graceTimer = setTimeout(() => forceTerminate(child, platform), options.abortGraceMs ?? ABORT_GRACE_MS)
    // A CLI that ignores the kill, or a grandchild holding the pipe open, can keep `close` from ever
    // firing. The turn is settled anyway rather than leaving Stop spinning forever.
    giveUpTimer = setTimeout(
      () => finish(new Error('Stopped by the user.')),
      options.abortGiveUpMs ?? ABORT_GIVE_UP_MS
    )
  }
  if (request.signal.aborted) onAbort()
  else request.signal.addEventListener('abort', onAbort, { once: true })

  let buffer = ''
  const consume = (line: string): void => {
    if (line === '') return
    let event: CliEvent
    try {
      event = JSON.parse(line) as CliEvent
    } catch {
      return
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
  child.stdout?.setEncoding('utf8')
  child.stdout?.on('data', (chunk: string) => {
    buffer += chunk
    let newline = buffer.indexOf('\n')
    while (newline >= 0) {
      const line = buffer.slice(0, newline).trim()
      buffer = buffer.slice(newline + 1)
      newline = buffer.indexOf('\n')
      consume(line)
    }
  })
  // A last event without a trailing newline is still an event; a truncated pipe must not swallow it.
  child.stdout?.on('end', () => {
    consume(buffer.trim())
    buffer = ''
  })
  child.stderr?.setEncoding('utf8')
  child.stderr?.on('data', (chunk: string) => {
    stderr += chunk
  })
  child.on('error', (error) => finish(error))
  child.on('close', (code) => {
    // Streams are allowed to close before their `end` event (a destroyed pipe, a test double), so the
    // last unterminated line is consumed here as well: one event must not be lost to event order.
    consume(buffer.trim())
    buffer = ''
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

/** The conversation id a background skill write uses, kept here so its cleanup cannot drift. */
export const skillConversationId = (chatId: string): string => `skill-${chatId}`

export const createCliEngine = (
  runtime: CliRuntime,
  host: CliEngineHost,
  options: CliEngineOptions = {}
): AgentEngine => ({
  id: runtime.id,
  listModels: async () => runtime.models,
  completeTurn: async (request: EngineTurnRequest): Promise<EngineTurnResult> => {
    const startedAt = Date.now()
    const key = sessionKey(runtime.id, request.conversationId)
    const kept = sessions.get(key) ?? host.nativeSessions?.read(runtime.id, request.conversationId)
    const prompt = kept === undefined ? transcriptPrompt(request.history) : latestUserPrompt(request.history)
    let outcome: CliRunOutcome
    try {
      outcome = await runOnce(runtime, host, request, prompt, kept, randomUUID(), options)
    } catch (error) {
      // The stored session is gone (pruned, reinstalled, or it was another CLI's). One fresh session
      // with the transcript is the recovery; anything else is the real failure.
      if (kept === undefined || !isMissingSession(error)) throw error
      sessions.delete(key)
      host.nativeSessions?.forget(runtime.id, request.conversationId)
      outcome = await runOnce(
        runtime,
        host,
        request,
        transcriptPrompt(request.history),
        undefined,
        randomUUID(),
        options
      )
    }
    if (outcome.sessionId !== undefined) {
      sessions.set(key, outcome.sessionId)
      host.nativeSessions?.write(runtime.id, request.conversationId, outcome.sessionId)
    }
    return { content: outcome.text, toolCalls: [], startedAt }
  }
})

/** Forget a conversation's CLI session (a chat deleted, or its engine changed away and back). */
export const forgetCliSession = (
  engineId: string,
  conversationId: string,
  nativeSessions?: CliNativeSessionStore
): void => {
  sessions.delete(sessionKey(engineId, conversationId))
  nativeSessions?.forget(engineId, conversationId)
}

/** Forget both the conversation's session and the skill writer's background session. */
export const forgetChatCliSessions = (
  engineIds: Iterable<string>,
  chatId: string,
  nativeSessions?: CliNativeSessionStore
): void => {
  for (const engineId of engineIds) {
    forgetCliSession(engineId, chatId, nativeSessions)
    forgetCliSession(engineId, skillConversationId(chatId))
  }
}
