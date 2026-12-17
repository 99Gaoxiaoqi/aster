/**
 * The page-side Chrome identity, run in the page's own world by the frame preload.
 *
 * This function is serialized by `contextBridge.executeInMainWorld`, so it must stay self-contained:
 * every value it uses comes from its argument or from the page globals. It deliberately does not create
 * `window.chrome` on a page that has none; on Electron web contents the engine already provides the
 * object and this only fills the members Chrome exposes (`app`, `csi`, `loadTimes`).
 */
export interface ChromeIdentityOptions {
  readonly languages?: readonly string[]
}

/** The shape exposed by Electron's contextBridge.executeInMainWorld. */
export interface ChromeIdentityBridge {
  readonly executeInMainWorld?: (details: { readonly func: (...args: never[]) => unknown; readonly args?: readonly unknown[] }) => void
}

export const installChromeIdentityInPage = (options: ChromeIdentityOptions = {}): void => {
  const page = globalThis as unknown as {
    location?: { protocol?: string }
    window?: { chrome?: unknown }
    navigator?: {
      userAgent?: string
      languages?: readonly string[]
      language?: string
      userAgentData?: unknown
    }
    Navigator?: { prototype: Record<string, unknown> }
    performance?: {
      timeOrigin: number
      now: () => number
      getEntriesByType: (name: string) => Array<Record<string, unknown>>
    }
    setTimeout?: (handler: () => void) => unknown
  }
  const protocol = page.location?.protocol ?? ''
  if (protocol !== 'http:' && protocol !== 'https:') return
  const chrome = page.window?.chrome
  if (!chrome || typeof chrome !== 'object') return
  const target = chrome as Record<string, unknown>
  const define = (name: string, value: unknown): void => {
    if (name in target) return
    try {
      Object.defineProperty(target, name, {
        value,
        writable: true,
        enumerable: true,
        configurable: true
      })
    } catch {
      // A frozen object: leave it as it is.
    }
  }

  const InstallState = { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' }
  const RunningState = { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' }
  define('app', {
    isInstalled: false,
    InstallState,
    RunningState,
    getDetails: function getDetails() {
      return null
    },
    getIsInstalled: function getIsInstalled() {
      return false
    },
    installState: function installState(callback?: (state: string) => void) {
      if (typeof callback !== 'function') return
      const report = (): void => callback(InstallState.NOT_INSTALLED)
      if (typeof page.setTimeout === 'function') page.setTimeout(report)
      else report()
    },
    runningState: function runningState() {
      return RunningState.CANNOT_RUN
    }
  })

  const perf = page.performance
  const nav = (): Record<string, unknown> | undefined => {
    if (!perf || typeof perf.getEntriesByType !== 'function') return undefined
    return perf.getEntriesByType('navigation')[0]
  }
  const at = (offset: number | undefined): number => ((perf?.timeOrigin ?? 0) + (offset ?? 0)) / 1000
  const paint = (): number | undefined => {
    if (!perf || typeof perf.getEntriesByType !== 'function') return undefined
    const entry = perf.getEntriesByType('paint').find((candidate) => candidate['name'] === 'first-paint')
    const start = entry?.['startTime']
    return typeof start === 'number' ? start : undefined
  }

  define('csi', function csi() {
    const n = nav()
    const now = perf?.now() ?? 0
    const origin = perf?.timeOrigin ?? 0
    const dcl = n?.['domContentLoadedEventEnd']
    return {
      startE: Math.round(origin),
      onloadT: Math.round(origin + (typeof dcl === 'number' && dcl > 0 ? dcl : now)),
      pageT: now,
      tran: 15
    }
  })

  define('loadTimes', function loadTimes() {
    const n = nav()
    const protocolName = typeof n?.['nextHopProtocol'] === 'string' ? (n['nextHopProtocol'] as string) : ''
    const spdy = protocolName === 'h2' || protocolName === 'h3'
    const num = (key: string): number | undefined => {
      const value = n?.[key]
      return typeof value === 'number' ? value : undefined
    }
    const type = n?.['type']
    const firstPaint = paint()
    const dcl = num('domContentLoadedEventEnd')
    const load = num('loadEventEnd')
    return {
      requestTime: at(num('requestStart')),
      startLoadTime: at(num('startTime')),
      commitLoadTime: at(num('responseStart')),
      finishDocumentLoadTime: dcl !== undefined && dcl > 0 ? at(dcl) : 0,
      finishLoadTime: load !== undefined && load > 0 ? at(load) : 0,
      firstPaintTime: firstPaint !== undefined ? at(firstPaint) : 0,
      firstPaintAfterLoadTime: 0,
      navigationType: type === 'reload' ? 'Reload' : type === 'back_forward' ? 'BackForward' : 'Other',
      wasFetchedViaSpdy: spdy,
      wasNpnNegotiated: spdy,
      npnNegotiatedProtocol: spdy ? protocolName : 'unknown',
      wasAlternateProtocolAvailable: false,
      connectionInfo: protocolName || 'http/1.1'
    }
  })

  const navigatorLike = page.navigator
  try {
    const probe = navigatorLike?.userAgentData
    if (probe) {
      const proto = Object.getPrototypeOf(probe) as Record<string, unknown>
      const engineGetter = Object.getOwnPropertyDescriptor(proto, 'brands')
      if (engineGetter && typeof engineGetter.get === 'function' && !(engineGetter.get as { __asterPatched?: boolean }).__asterPatched) {
        const major = (String(navigatorLike?.userAgent ?? '').match(/Chrome\/(\d{1,4})/) || [])[1]
        if (major) {
          const greaseOf = (list: unknown): { brand: string; version: string } => {
            const entries = Array.isArray(list) ? list : []
            const found = entries.find((entry) => /not.?a.?brand/i.test(String((entry as { brand?: unknown })?.brand)))
            return found
              ? {
                  brand: String((found as { brand?: unknown }).brand),
                  version: String((found as { version?: unknown }).version)
                }
              : { brand: 'Not:A-Brand', version: '8' }
          }
          const brandsFor = (list: unknown): unknown[] => {
            const engine = Array.isArray(list) ? list : []
            if (engine.some((entry) => /google chrome/i.test(String((entry as { brand?: unknown })?.brand)))) return engine
            return [greaseOf(engine), { brand: 'Chromium', version: major }, { brand: 'Google Chrome', version: major }]
          }
          const patched = function (this: unknown): unknown[] {
            return brandsFor(engineGetter.get!.call(this))
          }
          ;(patched as { __asterPatched?: boolean }).__asterPatched = true
          Object.defineProperty(proto, 'brands', { configurable: true, get: patched })

          const engineHev = proto['getHighEntropyValues']
          if (typeof engineHev === 'function' && !(engineHev as { __asterPatched?: boolean }).__asterPatched) {
            const patchedHev = function (this: unknown, hints: unknown): Promise<unknown> {
              return (engineHev as (this: unknown, hints: unknown) => Promise<Record<string, unknown>>)
                .call(this, hints)
                .then((values) => {
                  if (!values || typeof values !== 'object') return values
                  const engine = values['brands'] || (engineGetter.get!.call(this) || [])
                  const full = typeof values['uaFullVersion'] === 'string' ? values['uaFullVersion'] : ''
                  const result: Record<string, unknown> = Object.assign({}, values, { brands: brandsFor(engine) })
                  if (full) {
                    const versionList = Array.isArray(values['fullVersionList']) ? values['fullVersionList'] : engine
                    const grease = greaseOf(versionList)
                    result['uaFullVersion'] = full
                    result['fullVersionList'] = [
                      { brand: grease.brand, version: /\./.test(grease.version) ? grease.version : grease.version + '.0.0.0' },
                      { brand: 'Chromium', version: full },
                      { brand: 'Google Chrome', version: full }
                    ]
                  }
                  return result
                })
            }
            ;(patchedHev as { __asterPatched?: boolean }).__asterPatched = true
            Object.defineProperty(proto, 'getHighEntropyValues', {
              configurable: true,
              writable: true,
              value: patchedHev
            })
          }
        }
      }
    }
  } catch {
    // An insecure context has no userAgentData; nothing to patch.
  }

  try {
    const tags = Array.isArray(options.languages) ? options.languages.filter((tag) => typeof tag === 'string' && tag.length > 0) : []
    const Nav = page.Navigator
    if (tags.length > 0 && Nav && Nav.prototype) {
      const current = navigatorLike?.languages
      const same =
        Array.isArray(current) &&
        current.length === tags.length &&
        tags.every((tag, index) => current[index] === tag)
      if (!same) {
        Object.defineProperty(Nav.prototype, 'languages', { configurable: true, get: () => tags.slice() })
        Object.defineProperty(Nav.prototype, 'language', { configurable: true, get: () => tags[0] })
      }
    }
  } catch {
    // A page with a frozen Navigator prototype keeps its engine value.
  }
}
