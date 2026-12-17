/**
 * The one lazy loader for `@earendil-works/pi-coding-agent`.
 *
 * The agent bundle is CommonJS and runs inside an Electron utilityProcess; the SDK is ESM-only. A
 * top-level import would fail before the process starts, so every runtime value from the SDK goes
 * through this module's single cached dynamic `import()`. Type-only imports elsewhere are erased at
 * compile time and do not touch this boundary.
 */
import type * as PiCodingAgent from '@earendil-works/pi-coding-agent'

export type PiSdk = typeof PiCodingAgent

/** Injectable only so tests can prove the shape check without the real package. */
export type PiSdkLoader = () => Promise<unknown>

let loaded: Promise<PiSdk> | null = null

const REQUIRED_FUNCTIONS = ['createAgentSession', 'ModelRuntime', 'SessionManager', 'defineTool'] as const

const loadDefault: PiSdkLoader = () => import('@earendil-works/pi-coding-agent')

/**
 * Load the SDK once per process and refuse a module that lacks the entry points the foundation
 * relies on. A cached rejection is cleared so a transient load failure can be retried.
 */
export const loadPiSdk = (loader: PiSdkLoader = loadDefault): Promise<PiSdk> => {
  if (loaded !== null) return loaded
  const attempt = loader().then((module) => {
    const candidate = module as Partial<Record<(typeof REQUIRED_FUNCTIONS)[number], unknown>>
    for (const name of REQUIRED_FUNCTIONS) {
      if (typeof candidate[name] !== 'function') {
        throw new Error('the pi-coding-agent SDK loaded without ' + name)
      }
    }
    return module as PiSdk
  })
  loaded = attempt
  void attempt.catch(() => {
    if (loaded === attempt) loaded = null
  })
  return attempt
}

/** Test seam: forget the cached module so another injected loader can run. */
export const resetPiSdkForTests = (): void => {
  loaded = null
}
