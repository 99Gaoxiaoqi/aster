/**
 * The MCP-status IPC family: what the agent's MCP servers are doing, and a request to reconnect them.
 *
 * Owns: `aster:mcp:*` - two channels, both answered by the running agent. They read; the reconnect is
 * asked for and its progress arrives through the agent family's own pushes.
 *
 * Does not own the servers: `ipc/agent.ts` serves `aster:agent:*`, which is the conversation. This file
 * only answers "what are the servers doing" for the settings surface.
 *
 * Why this field comes through the door: `agent` is a module-level `let`, null until bootstrap has
 * started it, and replaced when the provider changes.
 *
 * Both channels answer the same empty shape when there is no agent, so the surface can draw "none" and
 * never has to special-case a process that has not started yet.
 *
 * Registration: called from inside `registerIpc()` where these two handlers used to sit, in the same
 * synchronous stretch as the first page load.
 */

import { handleIpc } from '../ipc-handle'

import type { AgentHost } from '../agent-host'

export interface McpIpcDeps {
  /** The running agent, read per call. */
  agent: () => AgentHost | null
}

export function registerMcpIpc(deps: McpIpcDeps): void {
handleIpc('aster:mcp:states', ['shell'], () => deps.agent()?.mcpStates() ?? { states: [], problem: null })

handleIpc('aster:mcp:reload', ['shell'], () => deps.agent()?.reloadMcp() ?? { states: [], problem: null })
}
