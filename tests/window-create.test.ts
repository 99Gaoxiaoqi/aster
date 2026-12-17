import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { ipcSurfaceRole, registerIpcSurface } from '../src/main/ipc-sender.js'
import { WindowRegistry } from '../src/main/window-registry.js'
import {
  createWindow,
  type WindowContext,
  type WindowCreateDeps
} from '../src/main/window/create.js'

/**
 * @kind regression
 *
 * The window constructor is the one place where a private session, a permission handler and the first
 * page load meet. The order matters: a page that can ask before `installPrivate` has run gets an
 * answer from Electron's default instead of ours. This test drives the injected constructor, so it
 * observes that order rather than reading the source and hoping the calls stay in the same paragraph.
 */

interface Made {
  deps: WindowCreateDeps
  events: string[]
  options: Electron.BrowserWindowConstructorOptions
  registry: WindowRegistry<WindowContext>
  webContentsEvents: Array<{ name: string; handler: (...args: unknown[]) => void }>
  webContentsId: number
  session: {
    partition: string
    clearStorageData: () => Promise<void>
    clearCache: () => Promise<void>
  }
}

class FakeManager {
  constructor(..._args: unknown[]) {}
  setMediaWatch(..._args: unknown[]): void {}
  setNetworkLog(..._args: unknown[]): void {}
  setShortcutBinder(..._args: unknown[]): void {}
  applyPresence(..._args: unknown[]): void {}
  activeTab(): { id: number } | null {
    return null
  }
  getTab(): null {
    return null
  }
  activate(..._args: unknown[]): void {}
  close(): void {}
}

class FakeQuitHold {
  constructor(..._args: unknown[]) {}
  press(): void {}
  release(): void {}
}

const makeDeps = (): Made => {
  const events: string[] = []
  const webContentsEvents: Array<{ name: string; handler: (...args: unknown[]) => void }> = []
  let id = 7
  let contentsId = 1000
  const registry = new WindowRegistry<WindowContext>()
  const session = {
    partition: 'aster-private-test',
    clearStorageData: async () => undefined,
    clearCache: async () => undefined
  }

  class FakeWindow {
    readonly id: number
    readonly webContents = {
      id: contentsId++,
      setWindowOpenHandler: (_handler: unknown) => undefined,
      on: (name: string, handler: (...args: unknown[]) => void) => {
        webContentsEvents.push({ name, handler })
      },
      once: (name: string, handler: (...args: unknown[]) => void) => {
        webContentsEvents.push({ name, handler })
      }
    }
    readonly options: Electron.BrowserWindowConstructorOptions

    constructor(options: Electron.BrowserWindowConstructorOptions) {
      this.id = id++
      this.options = options
      made.options = options
      made.webContentsId = this.webContents.id
      events.push('construct')
    }

    once(_name: string, _handler: (...args: unknown[]) => void): this {
      return this
    }
    on(_name: string, _handler: (...args: unknown[]) => void): this {
      return this
    }
    show(): void {
      events.push('show')
    }
    setFullScreen(_value: boolean): void {}
    maximize(): void {}
    isDestroyed(): boolean {
      return false
    }
    isMinimized(): boolean {
      return false
    }
    restore(): void {}
    focus(): void {}
    isFullScreen(): boolean {
      return false
    }
    isMaximized(): boolean {
      return false
    }
    getBounds(): { width: number; height: number; x: number; y: number } {
      return { width: 1000, height: 720, x: 0, y: 0 }
    }
    destroy(): void {}
    loadFile(file: string): Promise<void> {
      events.push(`loadFile:${file}`)
      return Promise.resolve()
    }
    loadURL(url: string): Promise<void> {
      events.push(`loadURL:${url}`)
      return Promise.resolve()
    }
  }

  const made: Made = {
    deps: {
      BrowserWindow: FakeWindow as unknown as WindowCreateDeps['BrowserWindow'],
      BrowserManager: FakeManager as unknown as WindowCreateDeps['BrowserManager'],
      QuitHold: FakeQuitHold as unknown as WindowCreateDeps['QuitHold'],
      inMemorySessionFor: () => {
        events.push('inMemorySessionFor')
        return session as never
      },
      privatePartitionFor: (value: string) => {
        events.push('privatePartitionFor')
        return value
      },
      littleWindowBounds: () => ({
        width: 420,
        height: 260,
        x: 70,
        y: 80
      }),
      registerShortcuts: ((_win: unknown, _actions: unknown, _overrides: unknown, _onKey: unknown) => {
        events.push('registerShortcuts')
        return {
          dispose: () => undefined,
          attach: () => undefined,
          report: { registered: [], unparsed: [], conflicts: [] }
        }
      }) as unknown as WindowCreateDeps['registerShortcuts'],
      hostOf: () => null,
      applyBrowserIdentity: () => {
        events.push('applyBrowserIdentity')
      },
      defaultWindowState: {
        width: 1200,
        height: 800,
        maximized: false,
        fullscreen: false
      },
      defaultProfileId: 'default',
      actions: [],
      newId: () => 'id-test',
      pointerWorkArea: () => {
        events.push('pointerWorkArea')
        return { x: 0, y: 0, width: 1920, height: 1040 }
      },
      rendererUrl: () => undefined,
      paths: {
        preload: 'preload.js',
        renderer: 'index.html',
        littleRenderer: 'little.html'
      },
      registerIpcSurface: (id, surface) => registerIpcSurface(id, surface),
      windows: registry,
      windowStateByWindow: new Map(),
      privateWindowSessions: new Map(),
      persistence: {
        readWindowStates: () => [],
        writeWindowStateList: () => undefined,
        readSession: () => ({ windows: [], activeWindow: 0 }),
        writeSession: () => undefined,
        writeRuntimeRecord: () => undefined
      },
      agentNotifications: {
        discard: () => undefined,
        needsYou: () => undefined,
        finished: () => undefined
      } as unknown as WindowCreateDeps['agentNotifications'],
      networkLog: {} as WindowCreateDeps['networkLog'],
      sitePermissions: {
        install: () => undefined,
        installPrivate: () => {
          events.push('installPrivate')
        },
        forget: () => undefined
      },
      storesFor: () => ({ history: { append: () => undefined } }),
      settings: () => null,
      signIns: () => null,
      extensionShims: () => null,
      permissions: () => null,
      activity: () => null,
      spaces: () => null,
      mediaManager: () => null,
      agentTabLimit: () => 20,
      keyOverrides: () => ({}),
      installInternalProtocols: () => {
        events.push('installInternalProtocols')
      },
      sendTo: () => undefined,
      handleWindowOpen: (_context, url, disposition) => {
        events.push(`handleWindowOpen:${url}:${disposition}`)
      },
      startActivityMigrationOnce: () => undefined,
      onMainWindowClosed: () => undefined,
      quitApp: () => undefined
    },
    events,
    options: {},
    registry,
    webContentsEvents,
    webContentsId: 0,
    session
  }

  return made
}

test('a private window gets its permission handler before the first page load', () => {
  const made = makeDeps()
  const state = { width: 900, height: 700, x: 11, y: 22, maximized: false, fullscreen: false }
  const context = createWindow(made.deps, { kind: 'private', state })

  assert.equal(context.kind, 'private')
  assert.equal(context.privateSession, made.session)
  assert.equal(made.session.partition, 'aster-private-test')
  assert.equal(made.options.width, 900)
  assert.equal(made.options.height, 700)
  assert.equal(made.options.x, 11)
  assert.equal(made.options.y, 22)
  assert.equal(made.options.webPreferences?.preload, 'preload.js')
  assert.equal(made.options.webPreferences?.session, made.session)
  assert.equal(made.options.webPreferences?.sandbox, true)
  assert.equal(made.options.webPreferences?.contextIsolation, true)
  assert.equal(made.options.webPreferences?.nodeIntegration, false)

  const installed = made.events.indexOf('installPrivate')
  const loaded = made.events.findIndex((event) => event.startsWith('loadFile:'))
  assert.ok(installed >= 0, 'the private permission handler was never installed')
  assert.ok(loaded >= 0, 'the private window was never loaded')
  assert.ok(installed < loaded, `installPrivate must precede the page load: ${made.events.join(' -> ')}`)
  assert.ok(
    made.events.indexOf('installInternalProtocols') < made.events.indexOf('construct'),
    'the private session protocols must exist before the window that uses them'
  )
})

test('a regular window has no private session and still loads the shell', () => {
  const made = makeDeps()
  const context = createWindow(made.deps, { kind: 'regular' })

  assert.equal(context.privateSession, null)
  assert.equal(made.options.width, 1200)
  assert.equal(made.options.height, 800)
  assert.equal('session' in (made.options.webPreferences ?? {}), false)
  assert.equal(made.events.includes('installPrivate'), false)
  assert.equal(made.events.includes('registerShortcuts'), true)
  assert.equal(made.registry.get(context.win.id)?.value, context)
  assert.equal(made.events.some((event) => event === 'loadFile:index.html'), true)
})

test('the window factory has no runtime imports back into the application', () => {
  const root = process.env.ASTER_REPO_ROOT ?? ''
  const source = readFileSync(path.join(root, 'src/main/window/create.ts'), 'utf8')
  const imports = [...source.matchAll(/^import (.+) from /gm)].map((match) => match[1])
  assert.ok(imports.length > 0, 'the import scan read nothing')
  assert.deepEqual(imports.filter((clause) => !clause.startsWith('type ')), [], 'every runtime edge belongs in the dependency object')
})

test('a Little Window uses the pointer display and the Little renderer', () => {
  const made = makeDeps()
  const context = createWindow(made.deps, {
    kind: 'little',
    requested: { width: 360, height: 240 }
  })

  assert.equal(made.options.width, 420)
  assert.equal(made.options.height, 260)
  assert.equal(made.options.x, 70)
  assert.equal(made.options.y, 80)
  assert.equal(made.events.includes('pointerWorkArea'), true)
  assert.equal(made.events.includes('registerShortcuts'), false)
  assert.equal(made.events.some((event) => event === 'loadFile:little.html'), true)
  assert.equal(context.kind, 'little')
})

const fireWebContents = (
  made: Made,
  name: string,
  details: { url: string; isMainFrame?: boolean }
): { prevented: boolean } => {
  const listeners = made.webContentsEvents.filter((event) => event.name === name)
  assert.ok(listeners.length > 0, `no ${name} listener was installed`)
  let prevented = false
  const event = {
    url: details.url,
    isMainFrame: details.isMainFrame ?? true,
    preventDefault: () => {
      prevented = true
    }
  }
  for (const listener of listeners) listener.handler(event)
  return { prevented }
}

test('a shell navigation lock is installed for all three navigation events', () => {
  const made = makeDeps()
  createWindow(made.deps, { kind: 'regular' })
  const names = made.webContentsEvents.map((event) => event.name)
  for (const name of ['will-navigate', 'will-redirect', 'will-frame-navigate']) {
    assert.equal(names.filter((item) => item === name).length, 1, `${name} must have one listener`)
  }
})

test('the shell allows its own renderer document and does not route it', () => {
  const made = makeDeps()
  createWindow(made.deps, { kind: 'regular' })
  const result = fireWebContents(made, 'will-navigate', { url: 'file:///index.html?view=settings' })
  assert.equal(result.prevented, false)
  assert.equal(made.events.some((event) => event.startsWith('handleWindowOpen:')), false)
})

test('an external link from the shell is blocked and routed to the same window-open path', () => {
  const made = makeDeps()
  createWindow(made.deps, { kind: 'regular' })
  const result = fireWebContents(made, 'will-navigate', { url: 'https://example.com/a' })
  assert.equal(result.prevented, true)
  assert.deepEqual(
    made.events.filter((event) => event.startsWith('handleWindowOpen:')),
    ['handleWindowOpen:https://example.com/a:foreground-tab']
  )
})

test('a non-http document such as about:blank is blocked and not routed', () => {
  const made = makeDeps()
  createWindow(made.deps, { kind: 'regular' })
  const result = fireWebContents(made, 'will-navigate', { url: 'about:blank' })
  assert.equal(result.prevented, true)
  assert.equal(made.events.some((event) => event.startsWith('handleWindowOpen:')), false)
})

test('a redirect and a subframe navigation to the web are both locked', () => {
  const made = makeDeps()
  createWindow(made.deps, { kind: 'regular' })
  const redirect = fireWebContents(made, 'will-redirect', {
    url: 'https://redirect.example.com/',
    isMainFrame: true
  })
  const subframe = fireWebContents(made, 'will-frame-navigate', {
    url: 'https://frame.example.com/',
    isMainFrame: false
  })
  assert.equal(redirect.prevented, true)
  assert.equal(subframe.prevented, true)
  assert.deepEqual(
    made.events.filter((event) => event.startsWith('handleWindowOpen:')),
    ['handleWindowOpen:https://redirect.example.com/:foreground-tab', 'handleWindowOpen:https://frame.example.com/:foreground-tab']
  )
})

test('the main-frame will-frame-navigate event is not a second route for one link', () => {
  const made = makeDeps()
  createWindow(made.deps, { kind: 'regular' })
  const main = fireWebContents(made, 'will-navigate', { url: 'https://example.com/once' })
  const frame = fireWebContents(made, 'will-frame-navigate', {
    url: 'https://example.com/once',
    isMainFrame: true
  })
  assert.equal(main.prevented, true)
  assert.equal(frame.prevented, false)
  assert.equal(
    made.events.filter((event) => event.startsWith('handleWindowOpen:')).length,
    1,
    'one link must not open two tabs'
  )
})

test('a Little Window allows only its own little renderer and still routes web links', () => {
  const made = makeDeps()
  createWindow(made.deps, { kind: 'little' })
  const own = fireWebContents(made, 'will-navigate', { url: 'file:///little.html' })
  const other = fireWebContents(made, 'will-navigate', { url: 'file:///index.html' })
  const external = fireWebContents(made, 'will-navigate', { url: 'https://example.org/' })
  assert.equal(own.prevented, false)
  assert.equal(other.prevented, true)
  assert.equal(external.prevented, true)
  assert.deepEqual(
    made.events.filter((event) => event.startsWith('handleWindowOpen:')),
    ['handleWindowOpen:https://example.org/:foreground-tab']
  )
})

test('a regular window registers its webContents as the shell surface and forgets it on destroy', () => {
  const made = makeDeps()
  createWindow(made.deps, { kind: 'regular' })
  assert.equal(ipcSurfaceRole(made.webContentsId), 'shell')
  const destroyed = made.webContentsEvents.find((event) => event.name === 'destroyed')
  assert.ok(destroyed !== undefined, 'the window must listen for its webContents being destroyed')
  destroyed.handler()
  assert.equal(ipcSurfaceRole(made.webContentsId), undefined)
})

test('a private window is a shell surface and a Little Window is the little surface', () => {
  const privateMade = makeDeps()
  createWindow(privateMade.deps, { kind: 'private' })
  assert.equal(ipcSurfaceRole(privateMade.webContentsId), 'shell')
  privateMade.webContentsEvents.find((event) => event.name === 'destroyed')?.handler()
  assert.equal(ipcSurfaceRole(privateMade.webContentsId), undefined)

  const littleMade = makeDeps()
  createWindow(littleMade.deps, { kind: 'little' })
  assert.equal(ipcSurfaceRole(littleMade.webContentsId), 'little')
  littleMade.webContentsEvents.find((event) => event.name === 'destroyed')?.handler()
  assert.equal(ipcSurfaceRole(littleMade.webContentsId), undefined)
})
