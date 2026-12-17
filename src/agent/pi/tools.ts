/**
 * Aster's tool table as pi `ToolDefinition`s.
 *
 * Names, descriptions and JSON Schemas come from the existing `TOOL_FUNCTIONS` / MCP sources
 * unchanged; this module only wraps them for pi, keeps the active set in sync with
 * `offeredTools(searchConfig) + MCP`, and hands every tool to `guardTools`.
 */
import type { ToolDefinition } from '@earendil-works/pi-coding-agent'
import type { SearchConfig } from '../../shared/search'
import type { ToolFunctionSpec } from '../engines/contract'
import { engineTools, offeredTools, type ToolSourceHost } from '../tool-offering'
import { loadPiSdk } from './sdk'
import { guardTools, normalizeToolError, normalizeToolResult } from './tool-guard'

export interface PiToolCallContext {
  callId: string
  signal?: AbortSignal
  onProgress?: (details: unknown) => void
}

export type PiToolExecutor = (
  name: string,
  args: Record<string, unknown>,
  context: PiToolCallContext
) => Promise<unknown>

export interface BuildPiToolsOptions {
  tools: readonly ToolFunctionSpec[]
  execute: PiToolExecutor
  supportsImages: () => boolean
  timeouts?: Readonly<Record<string, number>>
}

const asArgs = (params: unknown): Record<string, unknown> =>
  typeof params === 'object' && params !== null && !Array.isArray(params)
    ? (params as Record<string, unknown>)
    : {}

const labelFor = (name: string): string => name

export const buildPiTools = async (options: BuildPiToolsOptions): Promise<ToolDefinition[]> => {
  const sdk = await loadPiSdk()
  const tools = options.tools.map((spec) =>
    sdk.defineTool({
      name: spec.name,
      label: labelFor(spec.name),
      description: spec.description,
      parameters: spec.parameters as unknown as ToolDefinition['parameters'],
      executionMode: 'sequential',
      execute: async (toolCallId, params, signal, onUpdate) => {
        try {
          const result = await options.execute(spec.name, asArgs(params), {
            callId: toolCallId,
            ...(signal === undefined ? {} : { signal }),
            onProgress: (details) => {
              onUpdate?.({
                content: [{ type: 'text', text: '' }],
                details: details as never
              })
            }
          })
          return normalizeToolResult(spec.name, result, options.supportsImages())
        } catch (error) {
          return normalizeToolError(error)
        }
      }
    })
  )
  return guardTools(tools, options.timeouts === undefined ? {} : { timeouts: options.timeouts })
}

/**
 * The active tool names for a round: exactly what Aster offers the model today, including MCP.
 * Lane B calls `session.setActiveToolsByName(piActiveToolNames(searchConfig, mcp))` each round.
 */
export const piActiveToolNames = (searchConfig: SearchConfig | null, mcp: ToolSourceHost): string[] =>
  engineTools(offeredTools(searchConfig), mcp).map((tool) => tool.name)
