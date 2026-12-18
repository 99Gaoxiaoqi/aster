/**
 * The one place that knows which network layer owns browser traffic right now.
 *
 * `net.ts` applies the user's Settings proxy to every session. When extension support starts, its
 * `chrome.proxy` controller becomes the owner of that decision. `net.ts` registers the concrete
 * applier here; the extension controller calls it with the effective Electron ProxyConfig, so user
 * settings and extension choices always arrive through the same path (including app.setProxy and
 * closing pooled connections).
 */
import type { ElectronProxyConfig } from './proxy'
import type { ExtensionProxy } from './extensions/extension-proxy'

let applyRules: ((config: ElectronProxyConfig, privateOnly: boolean) => void) | null = null
let controller: ExtensionProxy | null = null

export function registerProxyRuleApplier(applier: (config: ElectronProxyConfig, privateOnly: boolean) => void): void {
  applyRules = applier
}

export function setExtensionProxyController(next: ExtensionProxy | null): void {
  controller = next
}

export function extensionProxyController(): ExtensionProxy | null {
  return controller
}

/** Returns true when an extension controller took ownership of this update. */
export function routeProxyRules(config: ElectronProxyConfig): boolean {
  if (controller === null) return false
  controller.setBaseline(config)
  return true
}

/** Called by the extension controller for each effective config change. */
export function applyProxyRules(config: ElectronProxyConfig, privateOnly = false): void {
  applyRules?.(config, privateOnly)
}
