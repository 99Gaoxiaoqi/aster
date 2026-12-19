/**
 * @kind behavior
 *
 * Row-level settings anchors (#259): the four stable ids and their panes, the DOM markers on the
 * target rows, the store's pending anchor lifecycle, and the reveal (scroll centre, shared wash,
 * focus the row, fall back to the pane top for unknown/missing anchors).
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { ANCHORS, focusRowControl, resolveAnchor, revealSettingsAnchor } from '../src/renderer/src/settings-anchors.js'
import { settingsAnchorCopy } from '../src/renderer/src/copy/settings-anchors.js'
import { useShell } from '../src/renderer/src/store.js'
import { codeOnly } from './support/source-window.js'

const ROOT = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const read = (relative: string): string => readFileSync(join(ROOT, relative), 'utf8').replace(/\r\n/g, '\n')

const SETTINGS = codeOnly(read('src/renderer/src/settings.tsx'))
const ANCHOR_HELPER = codeOnly(read('src/renderer/src/settings-anchors.ts'))
const AGENT_PANEL = codeOnly(read('src/renderer/src/agent-panel.tsx'))

const classList = () => {
  const classes = new Set<string>()
  return {
    add: (name: string) => classes.add(name),
    remove: (name: string) => classes.delete(name),
    contains: (name: string) => classes.has(name)
  }
}

const makeHarness = (options: { reducedMotion?: boolean; anchor?: string } = {}) => {
  const timers = new Map<number, { fn: () => void; ms: number }>()
  let nextTimer = 1
  const fakeWindow = {
    setTimeout: (fn: () => void, ms: number) => {
      const id = nextTimer++
      timers.set(id, { fn, ms })
      return id
    },
    clearTimeout: (id: number) => void timers.delete(id),
    matchMedia: () => ({ matches: options.reducedMotion === true })
  }
  const previousWindow = globalThis.window
  ;(globalThis as { window?: unknown }).window = fakeWindow
  const box = { top: 0, bottom: 100, left: 0, right: 100, width: 100, height: 100 }
  const targetRect = { top: 180, bottom: 220, left: 0, right: 100, width: 100, height: 20 }
  const target = {
    dataset: { settingsAnchor: options.anchor ?? 'agent.apiKey' },
    classList: classList(),
    tabIndex: 0,
    isConnected: true,
    focused: [] as Array<{ preventScroll?: boolean }>,
    scrolled: [] as Array<{ block: string; inline: string; behavior: string }>,
    focus(args?: { preventScroll?: boolean }) {
      this.focused.push(args ?? {})
    },
    scrollIntoView(args: { block: string; inline: string; behavior: string }) {
      this.scrolled.push(args)
    },
    getBoundingClientRect: () => targetRect,
    closest: () => null
  }
  const targets: Array<typeof target> = []
  const root = {
    scrollTop: 40,
    clientHeight: 100,
    querySelectorAll: (selector: string) => {
      if (selector === '[data-settings-anchor]') return targets
      if (selector === '.settings-row-hit') return targets.filter((row) => row.classList.contains('settings-row-hit'))
      return []
    },
    getBoundingClientRect: () => box
  }
  return {
    root,
    target,
    targets,
    timers,
    restore: () => {
      if (previousWindow === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = previousWindow
    }
  }
}

test('the anchor table maps the four ids to their panes and rejects unknown ids', () => {
  assert.deepEqual(Object.keys(ANCHORS).sort(), ['agent.apiKey', 'agent.baseUrl', 'agent.engine', 'browsing.proxy'])
  assert.equal(ANCHORS['agent.apiKey'].pane, 'agent')
  assert.equal(ANCHORS['agent.baseUrl'].pane, 'agent')
  assert.equal(ANCHORS['agent.engine'].pane, 'agent')
  assert.equal(ANCHORS['browsing.proxy'].pane, 'browsing')
  assert.equal(resolveAnchor('agent.apiKey')?.pane, 'agent')
  assert.equal(resolveAnchor('browsing.proxy')?.pane, 'browsing')
  assert.equal(resolveAnchor('agent.missing'), null)
  assert.equal(resolveAnchor('constructor'), null)
  assert.equal(resolveAnchor(null), null)
})

test('each anchored row carries its stable data attribute', () => {
  const provider = read('src/renderer/src/provider-settings.tsx')
  const engines = read('src/renderer/src/agent-engines-settings.tsx')
  const proxy = read('src/renderer/src/proxy-settings.tsx')
  assert.match(provider, /data-settings-anchor="agent\.apiKey"/)
  assert.match(provider, /data-settings-anchor="agent\.baseUrl"/)
  assert.match(engines, /data-settings-anchor="agent\.engine"/)
  assert.match(proxy, /data-settings-anchor="browsing\.proxy"/)
})

test('the store carries a pending anchor and clears it on close, override and consumption', () => {
  const state = useShell.getState()
  try {
    state.openSettings('agent', 'agent.engine')
    assert.equal(useShell.getState().settingsOpen, true)
    assert.equal(useShell.getState().settingsSection, 'agent')
    assert.equal(useShell.getState().settingsAnchor, 'agent.engine')
    state.openSettings('browsing')
    assert.equal(useShell.getState().settingsSection, 'browsing')
    assert.equal(useShell.getState().settingsAnchor, null, 'an open without an anchor must not keep the old one')
    state.openSettings('agent', 'agent.apiKey')
    state.clearSettingsAnchor()
    assert.equal(useShell.getState().settingsAnchor, null)
    state.openSettings('agent', 'agent.baseUrl')
    state.setSettingsOpen(false)
    assert.equal(useShell.getState().settingsAnchor, null, 'closing Settings drops any pending anchor')
    state.openSettings('agent', 'agent.baseUrl')
    assert.equal(state.consumeSettingsSection(), 'agent')
    assert.equal(useShell.getState().settingsSection, null)
  } finally {
    state.setSettingsOpen(false)
  }
})

test('opening with an anchor selects its pane, scrolls the row to centre, washes it and focuses it', () => {
  const harness = makeHarness()
  try {
    harness.targets.push(harness.target)
    const panes: string[] = []
    let cleared = 0
    revealSettingsAnchor(true, harness.root as unknown as HTMLElement, 'agent', 'agent.apiKey', (pane) => panes.push(pane), () => { cleared += 1 }, 'settings-row-hit', 1800)
    assert.deepEqual(panes, [])
    assert.equal(cleared, 1, 'the anchor is cleared after it is applied')
    assert.deepEqual(harness.target.scrolled[0], { block: 'center', inline: 'nearest', behavior: 'smooth' })
    assert.equal(harness.target.tabIndex, -1)
    assert.deepEqual(harness.target.focused, [{ preventScroll: true }])
    assert.equal(harness.target.classList.contains('settings-row-hit'), true)
    const wash = [...harness.timers.values()].find((timer) => timer.ms === 1800)
    assert.ok(wash, 'the 1800ms highlight timer must be scheduled')
    wash.fn()
    assert.equal(harness.target.classList.contains('settings-row-hit'), false, 'the wash is removed after 1800ms')
  } finally {
    harness.restore()
  }
})

test('reduced motion uses an instant scroll, and a pane mismatch switches panes before revealing', () => {
  const reduced = makeHarness({ reducedMotion: true })
  try {
    reduced.targets.push(reduced.target)
    revealSettingsAnchor(true, reduced.root as unknown as HTMLElement, 'agent', 'agent.apiKey', () => undefined, () => undefined, 'settings-row-hit', 1800)
    assert.equal(reduced.target.scrolled[0]?.behavior, 'auto')

    const mismatch = makeHarness()
    try {
      mismatch.targets.push(mismatch.target)
      const panes: string[] = []
      let cleared = 0
      revealSettingsAnchor(true, mismatch.root as unknown as HTMLElement, 'general', 'browsing.proxy', (pane) => panes.push(pane), () => { cleared += 1 }, 'settings-row-hit', 1800)
      assert.deepEqual(panes, ['browsing'])
      assert.equal(mismatch.root.scrollTop, 0)
      assert.equal(cleared, 0)
      assert.equal(mismatch.target.scrolled.length, 0)
      assert.equal(mismatch.target.focused.length, 0)
    } finally {
      mismatch.restore()
    }
  } finally {
    reduced.restore()
  }
})

test('unknown and missing anchors fall back to the pane top without scrolling or focusing', () => {
  const harness = makeHarness()
  try {
    harness.targets.push(harness.target)
    let cleared = 0
    revealSettingsAnchor(true, harness.root as unknown as HTMLElement, 'agent', 'agent.unknown', () => undefined, () => { cleared += 1 }, 'settings-row-hit', 1800)
    assert.equal(harness.root.scrollTop, 0)
    assert.equal(cleared, 1)
    assert.equal(harness.target.scrolled.length, 0)
    assert.equal(harness.target.focused.length, 0)

    const missing = makeHarness()
    try {
      const previousPerformance = globalThis.performance
      let now = 0
      Object.defineProperty(globalThis, 'performance', { value: { now: () => now }, configurable: true })
      try {
        let missingCleared = 0
        revealSettingsAnchor(true, missing.root as unknown as HTMLElement, 'agent', 'agent.apiKey', () => undefined, () => { missingCleared += 1 }, 'settings-row-hit', 1800)
        const retry = [...missing.timers.values()].find((timer) => timer.ms === 80)
        assert.ok(retry, 'a row that has not rendered yet is retried')
        now = 2000
        retry.fn()
        assert.equal(missing.root.scrollTop, 0)
        assert.equal(missingCleared, 1)
      } finally {
        Object.defineProperty(globalThis, 'performance', { value: previousPerformance, configurable: true })
      }
    } finally {
      missing.restore()
    }
  } finally {
    harness.restore()
  }
})

test('a row that arrives after the first frame is revealed once it mounts', () => {
  const harness = makeHarness()
  try {
    revealSettingsAnchor(true, harness.root as unknown as HTMLElement, 'agent', 'agent.apiKey', () => undefined, () => undefined, 'settings-row-hit', 1800)
    const retry = [...harness.timers.values()].find((timer) => timer.ms === 80)
    assert.ok(retry)
    harness.targets.push(harness.target)
    retry.fn()
    assert.equal(harness.target.scrolled.length > 0, true)
    assert.equal(harness.target.classList.contains('settings-row-hit'), true)
  } finally {
    harness.restore()
  }
})

test('opening without an anchor does nothing, and the surface wires the anchor lifecycle', () => {
  const harness = makeHarness()
  try {
    harness.targets.push(harness.target)
    let cleared = 0
    revealSettingsAnchor(true, harness.root as unknown as HTMLElement, 'agent', null, () => undefined, () => { cleared += 1 }, 'settings-row-hit', 1800)
    assert.equal(cleared, 0)
    assert.equal(harness.root.scrollTop, 40)
    assert.equal(harness.target.scrolled.length, 0)
    assert.equal(harness.target.focused.length, 0)
  } finally {
    harness.restore()
  }

  assert.match(SETTINGS, /resolveAnchor\(settingsAnchor\)\?\.pane \?\? section/)
  assert.match(SETTINGS, /revealSettingsAnchor\(open, panesRef\.current, current, settingsAnchor, setPane, clearSettingsAnchor, HIGHLIGHT_CLASS, HIGHLIGHT_MS\)/)
  assert.match(ANCHOR_HELPER, /target\.scrollIntoView\(\{ block: 'center', inline: 'nearest', behavior \}\)/)
  assert.match(ANCHOR_HELPER, /target\.focus\(\{ preventScroll: true \}\)/)
  assert.match(ANCHOR_HELPER, /target\.classList\.add\(highlightClass\)/)
  assert.match(ANCHOR_HELPER, /target\.classList\.remove\(highlightClass\)/)
  assert.match(SETTINGS, /const choosePane = \(id: string\): void => \{\s*clearSettingsAnchor\(\)/)
  assert.match(SETTINGS, /onChange=\{\(event\) => \{\s*setQuery\(event\.target\.value\)\s*setPicked\(null\)\s*clearSettingsAnchor\(\)/)
})

test('Tab from a focused anchor row enters its first control before the dialog ring', () => {
  let focused = 0
  const input = { tabIndex: 0, hidden: false, focus: () => { focused += 1 } }
  const disabled = { tabIndex: -1, hidden: false, focus: () => undefined }
  const hidden = { tabIndex: 0, hidden: true, focus: () => undefined }
  const row = {
    dataset: { settingsAnchor: 'agent.apiKey' },
    querySelectorAll: () => [disabled, hidden, input]
  }
  assert.equal(focusRowControl(row as unknown as Element, false), true)
  assert.equal(focused, 1, 'the first visible enabled control receives focus')
  assert.equal(focusRowControl(row as unknown as Element, true), false, 'Shift+Tab keeps the dialog ring behaviour')
  assert.equal(focusRowControl({ dataset: {} } as unknown as Element, false), false, 'an ordinary focused control is not a row')
  assert.equal(focusRowControl(null, false), false)
  assert.match(SETTINGS, /if \(!focusRowControl\(document\.activeElement, event\.shiftKey\)\) nextFocusable\(focusableIn\(dialog\), document\.activeElement, event\.shiftKey\)\?\.focus\(\)/)
})

test('both entry points pass their anchors and the new composer link has bilingual copy', () => {
  assert.match(AGENT_PANEL, /openSettings\('agent', 'agent\.engine'\)/)
  assert.match(AGENT_PANEL, /readOnly \|\| canRun \|\| failedCli !== undefined \? null : <button[\s\S]{0,180}openSettings\('agent', 'agent\.apiKey'\)/)
  assert.match(AGENT_PANEL, /settingsAnchorCopy\(language\)\.openSettings/)
  assert.match(AGENT_PANEL, /className="tool-button"/)
  assert.equal(settingsAnchorCopy('zh-CN').openSettings, '打开设置')
  assert.equal(settingsAnchorCopy('en').openSettings, 'Open settings')
})
