/**
 * The one question before any migration: can the engine load where our agent runs?
 *
 * We bundle src/agent to CommonJS and run it in an Electron utilityProcess. The SDK is ESM-only, so "it is on
 * npm" says nothing about whether it loads there. This module answers that with a single import, and nothing
 * else - if it cannot load, every other question about the migration is moot.
 *
 * Deliberately not a session yet: a session would need a provider and a network, and a probe that fails for
 * two possible reasons tells you nothing.
 */
export interface EngineProbe {
  readonly loaded: boolean
  /** The version the package reports, or null when it did not load. */
  readonly version: string | null
  /** What the import threw, when it threw. */
  readonly problem: string | null
}

/** The import, injectable so the rule can be tested where the package is not installed. */
export type EngineLoader = () => Promise<unknown>

const loadEngine: EngineLoader = () => import('@earendil-works/pi-coding-agent')

export const probeEngine = async (load: EngineLoader = loadEngine): Promise<EngineProbe> => {
  try {
    const engine = (await load()) as { createAgentSession?: unknown }
    const reported = (engine as { version?: unknown }).version
    const version = typeof reported === 'string' ? reported : null
    // Named on purpose: the migration needs `createAgentSession` specifically, and "the module loaded" is not
    // the same claim as "the function we depend on is there".
    if (typeof engine.createAgentSession !== 'function') {
      return { loaded: false, version, problem: 'the package loaded but createAgentSession is not a function' }
    }
    return { loaded: true, version, problem: null }
  } catch (error) {
    return { loaded: false, version: null, problem: (error as Error).message }
  }
}
