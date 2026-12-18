/**
 * @kind detection
 *
 * Where extension support is attached, and where it must not be.
 *
 * The rule is a privacy property, not a preference: a private tab's session is created in
 * `browser-manager.ts` and must never be handed to the extension library, never receive its preload,
 * and never contribute a tab to its list. None of that can be observed from a unit test - it needs a
 * real Electron session - so this reads the wiring itself, the way `closed-stack.test.ts` reads the
 * close path. It is a shape assertion, and it fails the moment the shape changes, which is the point.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { codeOnly } from './support/source-window.js'

const ROOT = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
/**
 * Read as code. The subjects are read once at module load, so the stripper has to be in this one function or
 * five later assertions are back to asking whether the characters appear. A commented-out registration is the
 * shape that matters here: half of extension support is "this is attached to the browsing session, not the
 * private one", and both halves look identical as text.
 */
const source = (rel: string): string => codeOnly(readFileSync(join(ROOT, rel), 'utf8'))

const sectionOf = (text: string, start: string, end: string): string => {
  const from = text.indexOf(start)
  assert.ok(from >= 0, `expected to find ${start}`)
  const to = text.indexOf(end, from)
  assert.ok(to > from, `expected to find ${end} after ${start}`)
  return text.slice(from, to)
}

const main = source('src/main/index.ts')
const manager = source('src/main/browser-manager.ts')
const host = source('src/main/extensions/host.ts')
const shims = source('src/main/extensions/shims.ts')
const extensionSetup = source('src/main/extensions/setup.ts')
const preload = source('src/preload/extension-shims.ts')

test('extension support starts on the browsing session, before the saved tabs come back', () => {
  const bootstrap = sectionOf(main, 'permissions = new PermissionStore', 'browserRouter = new BrowserRouter')
  const setupAt = bootstrap.indexOf('await runExtensionSetup()')
  const restoreAt = bootstrap.indexOf('for (const context of regularContexts) openInitial(context)')
  assert.ok(setupAt >= 0, 'extension support is not started during bootstrap')
  assert.ok(restoreAt > setupAt, 'the sink must exist before restored tabs are created')
  const setup = extensionSetup
  assert.match(setup, /const target = deps\.pageSession/, 'the browsing session, named once')
  assert.match(setup, /session: target/, 'the library and the shims get that session')
  assert.doesNotMatch(setup, /privateSessionFor|aster-private/, 'a private session is never passed in')
})

test('no preload is registered on the private session: extension support is not attached to it', () => {
  const setup = extensionSetup
  const registrations = setup.match(/registerPreloadScript/g) ?? []
  assert.equal(registrations.length, 0, 'registration belongs to ExtensionShims.install, and only for the target session')
  const install = sectionOf(shims, 'install(preloadPath: string): void {', 'private static readonly bySession')
  assert.match(install, /type: 'service-worker'/, 'MV3 workers need the shim')
  assert.match(install, /type: 'frame'/, 'extension pages need the shim')
  assert.match(host, /wire\.shims\.install\(wire\.shimPreload\)/, 'the shim must be registered before the library freezes chrome')
  const constructor = host.indexOf('new ElectronChromeExtensions')
  const shimInstall = host.indexOf('wire.shims.install')
  assert.ok(constructor > shimInstall, 'the shim preload has to be registered first')
})

test('a private tab is never added to the extension library, switched in it, or removed from it', () => {
  // Each profile session has its own extension set; the router sends a tab to the library of the
  // session that owns it, and private tabs are still excluded.
  assert.match(
    manager,
    /if \(this\.extensionVisible && !isPrivate && shellPage === null\) extensionTabs\?\.addTab\(view\.webContents, this\.win\)/
  )
  assert.match(
    manager,
    /if \(this\.extensionVisible && !record\.private && record\.shellPage === null\) extensionTabs\?\.selectTab\(record\.view\.webContents\)/
  )
  assert.match(
    manager,
    /if \(this\.extensionVisible && !record\.private\) \{[^}]*extensionTabs\?\.removeTab/
  )
})

test('a closed private tab is kept out of the list extensions read', () => {
  const stack = sectionOf(manager, 'private rememberClosed(', 'closedStackSnapshot()')
  assert.match(stack, /private: record\.private/, 'the entry remembers what it was')
  assert.match(stack, /profileId: record\.profileId \?\? DEFAULT_PROFILE_ID/, 'the entry remembers its profile')
  const host = sectionOf(extensionSetup, 'closedTabs: () =>', 'restoreClosed:')
  assert.match(host, /!entry\.private && entry\.profileId === profileId/)
})

test('every shim call is checked against the caller’s manifest, not just the preload', () => {
  const invoke = sectionOf(shims, 'private async invoke(', 'bookmarksChanged(')
  assert.match(invoke, /callerOf\(\)/, 'the caller is resolved from the context, not from a payload')
  assert.match(invoke, /has no/, 'the declared permission is checked again in main')
  assert.match(shims, /shims\.callerOf\(event\)/, 'a frame answers with its own url')
  assert.match(shims, /callerOfUrl\(worker\.scope\)/, 'a service worker answers with its scope')
  assert.match(shims, /worker\.ipc\.handle\(CRX_INVOKE/, 'a worker invoke does not reach ipcMain in Electron')
  assert.match(shims, /const CALLER_PATTERN = \/\^chrome-extension/, 'only a chrome-extension:// context may call')
})

test('the preload exposes its bridge only in chrome-extension frames and workers', () => {
  assert.match(preload, /const isServiceWorker = typeof window === 'undefined'/, 'worker preloads are detected without Location')
  const gateAt = preload.indexOf('const extensionContext =')
  assert.ok(gateAt >= 0, 'the extension protocol gate must exist')
  assert.match(preload.slice(gateAt, gateAt + 220), /typeof location !== 'undefined' && location.protocol === 'chrome-extension:'/)
  const listenerAt = preload.indexOf('ipcRenderer.on(CRX_EVENT', gateAt)
  const listenerGuardAt = preload.indexOf('if (extensionContext) {', gateAt)
  assert.ok(listenerGuardAt >= 0 && listenerAt > listenerGuardAt, 'non-extension frames must not register the bridge listener')
  const bottom = preload.slice(gateAt)
  const guardAt = bottom.indexOf('if (extensionContext) {')
  const exposeAt = bottom.indexOf("contextBridge.exposeInMainWorld('__asterCrxBridge'")
  assert.ok(guardAt >= 0 && exposeAt > guardAt, 'non-extension frames must not receive the main-world bridge')
  assert.equal(preload.split("contextBridge.exposeInMainWorld('__asterCrxBridge'").length - 1, 1)
})

test('the preload defines each API only when its permission is declared', () => {
  for (const permission of ['bookmarks', 'history', 'topSites', 'sessions', 'management']) {
    assert.match(preload, new RegExp(`permissions\\.includes\\('${permission}'\\)`))
  }
  assert.match(preload, /executeInMainWorld\(\{ func: install \}\)/, 'isolated frames get the APIs in the main world')
})

test('extension permissions, side panel and per-profile runtimes are wired', () => {
  const preload = source('src/preload/extension-shims.ts')
  const sidePanels = source('src/main/extensions/side-panels.ts')
  assert.match(preload, /optional_permissions/)
  assert.match(preload, /permissions\.request/)
  assert.match(preload, /events\.ack/)
  assert.match(shims, /family === 'permissions'/)
  assert.match(shims, /family === 'events'/)
  assert.match(shims, /case 'sidePanel'/)
  assert.match(extensionSetup, /ProfileExtensionManager/)
  assert.match(extensionSetup, /registerExtensionRuntime/)
  assert.match(extensionSetup, /installExtensionTabRouter/)
  assert.match(main, /ensureProfileExtensions\(profileId, madeSession\)/)
  assert.match(sidePanels, /new WebContentsView/)
  assert.match(sidePanels, /sidePanel\.open/)
})

test('extension-unloaded suspends the proxy controller by event id before getExtension catches up', () => {
  const unloaded = sectionOf(extensionSetup, "target.extensions.on('extension-unloaded'", 'controller.prune(')
  assert.match(unloaded, /\(_event, extension\) =>/, 'the handler must use the extension carried by the unload event')
  assert.match(unloaded, /controller\.unloaded\(extension\.id\)/, 'Electron still reports the extension as loaded inside this callback; suspend it by id')
  assert.doesNotMatch(unloaded, /controller\.sync\(\)/, 'sync inside the unload callback sees getExtension(id) as true and reapplies its proxy')
})

test('chrome.privacy answers not_controllable in both callback and Promise forms and is re-applied after the library preload', () => {
  const preload = source('src/preload/extension-shims.ts')
  const privacyAt = preload.indexOf("permissions.includes('privacy')")
  assert.ok(privacyAt >= 0, 'privacy is only exposed to an extension that declares the permission')
  const privacy = sectionOf(preload, "if (permissions.includes('privacy'))", 'setTimeout(() => {')
  assert.match(privacy, /levelOfControl: 'not_controllable'/, 'the setting reports not_controllable')
  assert.match(privacy, /typeof cb === 'function'/, 'a callback form must be answered, not left hanging')
  assert.match(privacy, /return Promise\.resolve\(result\)/, 'the MV3 Promise form must resolve')
  assert.match(privacy, /networkPredictionEnabled/, 'the settings the library exposes stay present')
  assert.match(privacy, /webRTCIPHandlingPolicy/)
  assert.match(privacy, /autofillAddressEnabled/)
  assert.match(privacy, /hyperlinkAuditingEnabled/)
  assert.match(preload, /if \(privacyValue !== undefined\) define\('privacy', privacyValue\)/, 'the library overwrites privacy with its stub; ours must be re-applied')
})

test('downloads.removeFile only deletes a finished file inside Downloads and marks the row removed', () => {
  const preload = source('src/preload/extension-shims.ts')
  const downloadsShim = source('src/main/extensions/shims-downloads.ts')
  const block = sectionOf(downloadsShim, "case 'downloads.removeFile':", "case 'downloads.erase':")
  assert.match(preload, /removeFile: call\('downloads\.removeFile'\)/)
  assert.match(block, /row\.state !== 'done'/, 'an unfinished download must not have a file removed')
  assert.match(block, /isInFolder\(row\.path, app\.getPath\('downloads'\)\)/, 'only files inside Downloads may be deleted')
  assert.match(block, /rmSync\(row\.path, \{ force: true \}\)/)
  assert.match(block, /downloads\.markRemoved\(rowId\)/, 'the row stays in history with exists false')
})

test('storage.sync repair runs before extensions load in the default and profile sessions', () => {
  const setup = source('src/main/extensions/setup.ts')
  const defaultCall = setup.indexOf('splitSyncStorage(target.storagePath')
  const support = setup.indexOf('await setupExtensionSupport(')
  assert.ok(defaultCall >= 0, 'the default session runs the repair')
  assert.ok(support > defaultCall, 'the repair must run before the library loads extensions')
  const profile = sectionOf(setup, 'function createProfileRuntime', 'const profileManager = new ProfileExtensionManager')
  assert.match(profile, /splitSyncStorage\(session\.storagePath/, 'each profile session runs the repair before its library is created')
})
