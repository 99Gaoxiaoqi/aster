/**
 * MCP servers, as the agent sees them.
 *
 * The protocol part that can be wrong without a process: what a server entry is allowed to look like,
 * what a tool is called once it is merged into one flat namespace, and how a response is framed.
 *
 * Three decisions worth the words:
 *
 *   Names are prefixed. The model gets one flat list of function names, so a server's `search` and a
 *   later server's `search` are the same name to it. `mcp__<server>__<tool>` keeps them apart and makes
 *   a transcript readable - you can tell where a call went without opening the config.
 *
 *   Config is sanitized, not trusted. `mcp.json` lives under the user's app data, which is to say it is
 *   a file an installer, a sync client, or a tired person can write. A malformed entry is dropped with
 *   a reason rather than spawning something with an odd command, and the reasons are returned so the
 *   settings page can show them instead of an empty list that looks like "no servers configured".
 *
 *   Stdio framing is newline-delimited JSON for this client. MCP also defines Content-Length framing
 *   for LSP compatibility; servers accept newline framing, and parsing both is a source of bugs nobody
 *   can see (a payload that happens to contain the header text). One framing, written down.
 */

export type McpTransport = 'stdio'

export interface McpServerConfig {
  readonly name: string
  readonly command: string
  readonly args: readonly string[]
  readonly env?: Readonly<Record<string, string>>
  /** Milliseconds to wait for one request before it is counted as failed. */
  readonly timeoutMs?: number
}

export interface McpToolSpec {
  readonly name: string
  readonly description?: string
  readonly inputSchema?: unknown
}

export interface McpConfigProblem {
  readonly index: number
  readonly reason: string
}

export interface McpConfig {
  readonly servers: readonly McpServerConfig[]
  readonly problems: readonly McpConfigProblem[]
}

export const DEFAULT_TIMEOUT_MS = 20_000
export const MAX_NAME_LENGTH = 40
export const MAX_SERVERS = 12
/** A tool name has to stay inside what every provider's function-name grammar allows. */
export const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/
const SEPARATOR = '__'

const cleanName = (value: string): string =>
  value
    .trim()
    .replace(/[^A-Za-z0-9_-]+/g, '-')
    // A double underscore inside either half would make `mcp__a__b` ambiguous to split, and a
    // tool name that cannot be split is a tool nobody can dispatch. Single underscores stay.
    .replace(/_{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, MAX_NAME_LENGTH)

/** `mcp__<server>__<tool>`, both halves cleaned so the result is a legal function name. */
export const toolNameFor = (server: string, tool: string): string => `mcp${SEPARATOR}${cleanName(server)}${SEPARATOR}${cleanName(tool)}`

/**
 * The inverse, for dispatch.
 *
 * Returns null rather than guessing when the name is not ours: `executeTool` falls through on unknown
 * names, and a server called `create` would otherwise swallow `create_bookmark`.
 */
export const splitToolName = (name: string): { server: string; tool: string } | null => {
  if (!name.startsWith(`mcp${SEPARATOR}`)) return null
  const rest = name.slice(`mcp${SEPARATOR}`.length)
  const at = rest.indexOf(SEPARATOR)
  if (at <= 0) return null
  const server = rest.slice(0, at)
  const tool = rest.slice(at + SEPARATOR.length)
  if (server === '' || tool === '') return null
  return { server, tool }
}

/**
 * Read `mcp.json`'s contents into something spawnable.
 *
 * Accepts both the shape this app writes and the shape other MCP clients use (`mcpServers` at the top
 * level, `{ "command": ..., "args": [...] }` per entry) because a person copying a server snippet from
 * a README should not have to translate it first. Anything refused comes back with a reason.
 */
export const sanitizeMcpConfig = (raw: unknown): McpConfig => {
  const servers: McpServerConfig[] = []
  const problems: McpConfigProblem[] = []
  const seen = new Set<string>()

  const list =
    raw !== null && typeof raw === 'object' && Array.isArray((raw as { mcpServers?: unknown }).mcpServers)
      ? ((raw as { mcpServers: unknown[] }).mcpServers as unknown[])
      : []

  if (list.length === 0) return { servers, problems }

  for (const [index, entry] of list.entries()) {
    if (index >= MAX_SERVERS) {
      problems.push({ index, reason: `超过 ${MAX_SERVERS} 个服务，后面的没读` })
      break
    }
    if (entry === null || typeof entry !== 'object') {
      problems.push({ index, reason: '不是一个对象' })
      continue
    }
    const candidate = entry as Record<string, unknown>
    const name = cleanName(typeof candidate.name === 'string' ? candidate.name : '')
    if (name === '') {
      problems.push({ index, reason: '缺少 name' })
      continue
    }
    if (seen.has(name.toLowerCase())) {
      problems.push({ index, reason: `name 重复：${name}` })
      continue
    }
    const command = typeof candidate.command === 'string' ? candidate.command.trim() : ''
    if (command === '') {
      problems.push({ index, reason: `${name} 缺少 command` })
      continue
    }
    // A command with a space in it is a command plus arguments written in the wrong field: the spawn
    // call does not go through a shell, so it would look for a file whose name contains a space.
    if (/\s/.test(command)) {
      problems.push({ index, reason: `${name} 的 command 里有空格，请把参数放进 args` })
      continue
    }

    const args = Array.isArray(candidate.args)
      ? candidate.args.filter((arg): arg is string => typeof arg === 'string')
      : []

    const env: Record<string, string> = {}
    if (candidate.env !== null && typeof candidate.env === 'object') {
      for (const [key, value] of Object.entries(candidate.env as Record<string, unknown>)) {
        if (typeof value === 'string') env[key] = value
      }
    }

    const timeoutMs =
      typeof candidate.timeoutMs === 'number' && Number.isFinite(candidate.timeoutMs) && candidate.timeoutMs > 0
        ? Math.min(candidate.timeoutMs, 120_000)
        : DEFAULT_TIMEOUT_MS

    seen.add(name.toLowerCase())
    servers.push({ name, command, args, ...(Object.keys(env).length === 0 ? {} : { env }), timeoutMs })
  }

  return { servers, problems }
}

/**
 * A listed tool as the model's function shape.
 *
 * The description is capped and the schema is passed through as-is: an MCP server's schema is its
 * contract, and rewriting it here would make the call it describes and the call we make disagree.
 */
export const toToolFunction = (server: string, tool: McpToolSpec): { name: string; description: string; parameters: unknown } => {
  const description = (tool.description ?? '').replace(/\s+/g, ' ').trim()
  return {
    name: toolNameFor(server, tool.name),
    description: `${description === '' ? '(no description)' : description} [MCP: ${cleanName(server)}]`.slice(0, 1000),
    parameters:
      tool.inputSchema !== null && typeof tool.inputSchema === 'object'
        ? tool.inputSchema
        : { type: 'object', properties: {}, additionalProperties: true }
  }
}

/** One JSON-RPC message, one line. */
export const encodeMessage = (message: unknown): string => `${JSON.stringify(message)}\n`

/**
 * Everything complete in the buffer, plus what is left over.
 *
 * A child process does not deliver one message per `data` event, so a parser that assumed it did would
 * lose every message that arrived glued to another. A line that is not JSON is reported rather than
 * swallowed: a server printing a banner to stdout is a server whose next message will look corrupt.
 */
export const decodeMessages = (
  buffer: string
): { messages: unknown[]; rest: string; problems: string[] } => {
  const messages: unknown[] = []
  const problems: string[] = []
  const cut = buffer.lastIndexOf('\n')
  if (cut < 0) return { messages, rest: buffer, problems }

  const complete = buffer.slice(0, cut)
  for (const line of complete.split('\n')) {
    const trimmed = line.trim()
    if (trimmed === '') continue
    try {
      messages.push(JSON.parse(trimmed))
    } catch {
      problems.push(trimmed.slice(0, 120))
    }
  }
  return { messages, rest: buffer.slice(cut + 1), problems }
}

/** The error text from a JSON-RPC error object, or null when the message is a normal result. */
export const errorFrom = (message: unknown): string | null => {
  if (message === null || typeof message !== 'object') return null
  const error = (message as { error?: unknown }).error
  if (error === null || error === undefined) return null
  if (typeof error === 'string') return error
  if (typeof error === 'object') {
    const typed = error as { message?: unknown; code?: unknown }
    const text = typeof typed.message === 'string' ? typed.message : JSON.stringify(error)
    return typeof typed.code === 'number' ? `${text} (${typed.code})` : text
  }
  return String(error)
}

/**
 * The text of an MCP tool result.
 *
 * MCP returns an array of content blocks; a model that gets the raw array spends tokens on
 * `{"type":"text",` and learns nothing. Text blocks are concatenated, an image is named rather than
 * inlined (the agent has a screenshot tool for pictures and no way to see base64), and anything else
 * is serialized so it is at least visible.
 */
export const resultText = (result: unknown): string => {
  if (result === null || typeof result !== 'object') return result === undefined ? '' : String(result)
  const body = result as { content?: unknown; isError?: unknown }
  if (!Array.isArray(body.content)) return JSON.stringify(result)
  const parts: string[] = []
  for (const block of body.content) {
    if (block === null || typeof block !== 'object') continue
    const typed = block as { type?: unknown; text?: unknown; mimeType?: unknown; data?: unknown }
    if (typed.type === 'text' && typeof typed.text === 'string') parts.push(typed.text)
    else if (typed.type === 'image') parts.push(`[image${typeof typed.mimeType === 'string' ? ` ${typed.mimeType}` : ''}]`)
    else parts.push(JSON.stringify(block))
  }
  const text = parts.join('\n')
  return body.isError === true ? `error: ${text}` : text
}
