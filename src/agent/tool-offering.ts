/**
 * What a model is offered: the built-in tool table, minus what this install cannot run, plus whatever
 * the MCP servers listed.
 *
 * Moved out of `agent/index.ts` (2026-12-14, `#148`) with the two module-level dependencies passed in
 * instead of captured: `searchConfig` and the MCP host. The bodies are the originals; only the
 * signatures changed, so `tests/tool-table.test.ts` still pins the table and nothing else has to know
 * these live in a second file.
 *
 * Why parameterised rather than imported: this file must be callable from a test with no singleton
 * configured. A function that reads module state cannot be tested for "search unconfigured hides
 * `web_search`" without configuring the whole agent host first.
 */

import type { SearchConfig } from '../shared/search'
import type { ToolFunctionSpec } from './engines/contract'
import { TOOL_FUNCTIONS, type ToolFunction } from './tools/definitions'

/** Just enough of `McpHost` for this file: the tool list, not the servers behind it. */
export interface ToolSourceHost {
  toolFunctions(): ReadonlyArray<{ name: string; description: string; parameters: unknown }>
}

/** The built-in tools plus whatever the configured MCP servers listed, in the engine's shape. */
export function engineTools(
  offered: readonly ToolFunction[],
  mcp: ToolSourceHost
): ToolFunctionSpec[] {
  return [
    ...offered.map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters
    })),
    ...mcp.toolFunctions().map((tool) => ({
      name: tool.name,
      description: tool.description,
      parameters: tool.parameters as ToolFunctionSpec['parameters']
    }))
  ]
}

/**
 * The built-in table minus tools this install cannot run.
 *
 * `web_search` stays in TOOL_FUNCTIONS so the registry, the prompt and the label tests see it; it is
 * removed from what a model is offered when no search key is configured. A tool that is offered and
 * fails on every call teaches the model to stop trying tools, which is worse than it never being there.
 */
export function offeredTools(searchConfig: SearchConfig | null): ToolFunction[] {
  return TOOL_FUNCTIONS.filter((tool) => tool.name !== 'web_search' || searchConfig !== null)
}
