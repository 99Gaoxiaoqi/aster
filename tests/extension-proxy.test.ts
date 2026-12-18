import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ExtensionProxy, createFileProxyStore } from '../src/main/extensions/extension-proxy'
import { PROXY_DEFAULTS, sanitizeProxy } from '../src/main/proxy'

const memoryStore = () => {
  let value = { entries: [] as any[] }
  return {
    get: () => ({ entries: value.entries.map((entry) => ({ ...entry, settings: { ...entry.settings } })) }),
    set: (next: { entries: any[] }) => { value = { entries: next.entries.map((entry) => ({ ...entry, settings: { ...entry.settings } })) } }
  }
}

test('last loaded extension owns the proxy and regular_only does not cover private sessions', () => {
  const store = memoryStore()
  let loaded = new Set<string>()
  const applied: Array<{ mode: string; privateOnly: boolean; rules?: string }> = []
  const controller = new ExtensionProxy({
    store,
    isLoaded: (id) => loaded.has(id),
    apply: (config, privateOnly) => applied.push({ mode: config.mode, privateOnly, ...(config.proxyRules === undefined ? {} : { rules: config.proxyRules }) }),
    baselineSettings: () => PROXY_DEFAULTS
  })
  const first = sanitizeProxy({ mode: 'fixed', protocol: 'socks5', host: 'one.example', port: 1080 })
  const second = sanitizeProxy({ mode: 'fixed', protocol: 'socks4', host: 'two.example', port: 1081 })
  controller.set('a', first, 'regular_only')
  controller.set('b', second, 'regular')
  controller.setBaseline({ mode: 'system' })
  controller.sync()
  assert.equal(controller.controllerId(), null)
  assert.equal(controller.get('a').levelOfControl, 'controllable_by_this_extension')
  loaded = new Set(['a', 'b'])
  controller.sync()
  assert.equal(controller.controllerId(), 'b')
  assert.equal(controller.levelOfControl('a'), 'controlled_by_other_extensions')
  assert.equal(controller.levelOfControl('b'), 'controlled_by_this_extension')
  assert.equal(controller.levelOfControl('c'), 'controlled_by_other_extensions')
  assert.equal(controller.configFor(false).proxyRules, 'socks4://two.example:1081')
  assert.equal(controller.configFor(true).proxyRules, 'socks4://two.example:1081')
  loaded = new Set(['a'])
  controller.sync()
  assert.equal(controller.controllerId(), 'a')
  assert.equal(controller.configFor(false).proxyRules, 'socks5://one.example:1080')
  assert.deepEqual(controller.configFor(true), { mode: 'system' })
  controller.forget('a')
  assert.equal(controller.controllerId(), null)
  assert.deepEqual(controller.configFor(false), { mode: 'system' })
  assert.ok(applied.length > 0)
})

test('an unload event releases the controller while getExtension still reports the extension loaded', () => {
  let loaded = new Set(['ext-a'])
  const store = memoryStore()
  const applied: Array<{ mode: string; privateOnly: boolean }> = []
  const controller = new ExtensionProxy({
    store,
    isLoaded: (id) => loaded.has(id),
    apply: (config, privateOnly) => applied.push({ mode: config.mode, privateOnly }),
    baselineSettings: () => PROXY_DEFAULTS
  })
  controller.set('ext-a', sanitizeProxy({ mode: 'fixed', protocol: 'socks5', host: 'proxy.example', port: 1080 }))
  assert.equal(controller.controllerId(), 'ext-a')
  // Electron emits extension-unloaded before getExtension(id) becomes null: sync() alone would re-apply it.
  assert.equal(loaded.has('ext-a'), true)
  controller.sync()
  assert.equal(controller.controllerId(), 'ext-a')
  controller.unloaded('ext-a')
  assert.equal(controller.controllerId(), null)
  assert.deepEqual(controller.configFor(false), { mode: 'system' })
  assert.equal(applied[applied.length - 1]?.mode, 'system')
  assert.equal(store.get().entries.length, 1, 'the extension\'s saved choice is kept for the next enable')
  controller.loaded('ext-a')
  assert.equal(controller.controllerId(), 'ext-a')
  assert.equal(controller.configFor(false).proxyRules, 'socks5://proxy.example:1080')
  loaded = new Set()
})

test('extension proxy preferences persist in the user data file and are pruned', () => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-ep-'))
  const file = join(dir, 'extension-proxy.json')
  let loaded = new Set(['ext-a'])
  const store = createFileProxyStore(file)
  const controller = new ExtensionProxy({
    store,
    isLoaded: (id) => loaded.has(id),
    apply: () => undefined,
    baselineSettings: () => PROXY_DEFAULTS
  })
  controller.set('ext-a', sanitizeProxy({ mode: 'fixed', protocol: 'https', host: 'proxy.example', port: 8443 }))
  controller.prune(new Set(['ext-a']))
  const again = new ExtensionProxy({
    store: createFileProxyStore(file),
    isLoaded: (id) => loaded.has(id),
    apply: () => undefined,
    baselineSettings: () => PROXY_DEFAULTS
  })
  again.sync()
  assert.equal(again.controllerId(), 'ext-a')
  assert.equal(again.configFor(false).proxyRules, 'https://proxy.example:8443')
  loaded = new Set()
  again.sync()
  assert.equal(again.controllerId(), null)
  again.prune(new Set())
})
