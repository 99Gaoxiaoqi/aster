import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { AdblockSettingsView } from '../src/renderer/src/adblock-settings.js'
import type { AdblockSettingsViewProps } from '../src/renderer/src/adblock-settings.js'
import { adblockCopy } from '../src/renderer/src/copy/adblock-copy.js'
import { remoteKeysCopy } from '../src/renderer/src/copy/remote-keys.js'
import { settingsB7Copy } from '../src/renderer/src/copy/settings-b7.js'
import { RemoteTunnelGroup } from '../src/renderer/src/remote-settings.js'
import { SelectionSettings } from '../src/renderer/src/selection-settings.js'
import type { AdblockReport as AdblockState } from '../src/shared/types.js'

/**
 * @kind regression
 *
 * Settings polish (#260): a disabled ghost keeps a readable token colour instead of 40% opacity,
 * narrow shows the pane name, the two leftover empty states use the shared skeleton, the remote
 * tunnel group says which state it is in and locks while remote access runs, and standalone
 * inputs share the 36px field height.
 */

const ROOT = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const read = (relative: string): string => readFileSync(join(ROOT, relative), 'utf8').replace(/\r\n/g, '\n')

const clean = (css: string): string => css.replace(/\/\*[\s\S]*?\*\//g, '')

const rule = (css: string, selector: string): string => {
  const pattern = new RegExp('(?:^|\\})\\s*' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^{}]*)\\}')
  const match = pattern.exec(clean(css))
  assert.ok(match, `missing CSS rule: ${selector}`)
  return match[1].replace(/\s+/g, ' ').trim()
}

const blockTokens = (css: string, selector: string): string => {
  const pattern = new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^{}]*)\\}')
  const match = pattern.exec(clean(css))
  assert.ok(match, `missing CSS block: ${selector}`)
  return match[1]
}

const tokenValue = (block: string, name: string): string => {
  const match = new RegExp(name.replace(/-/g, '\\-') + '\\s*:\\s*(#[0-9a-fA-F]{6})').exec(block)
  assert.ok(match, `missing token ${name}`)
  return match[1]
}

const luminance = (hex: string): number => {
  const channels = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255)
  const linear = channels.map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
}

const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

const t = (key: string, params?: Record<string, string | number>): string => {
  switch (key) {
    case 'adblock.section':
      return 'Ad blocking'
    case 'adblock.enable':
      return 'Enable ad blocking'
    case 'adblock.off':
      return 'Ad blocking is off'
    case 'adblock.lists':
      return 'Subscriptions'
    case 'adblock.refreshLists':
      return 'Refresh lists'
    case 'adblock.sitePlaceholder':
      return 'Sites allowed to show ads'
    case 'adblock.addException':
      return 'Add exception'
    case 'adblock.remove':
      return 'Remove'
    case 'adblock.noExceptions':
      return 'No site exceptions yet'
    case 'remote.tunnel':
      return 'Tunnel'
    case 'remote.tunnelQuick':
      return 'Quick link'
    case 'remote.tunnelNamed':
      return 'Named tunnel'
    case 'remote.hostname':
      return 'Public hostname'
    case 'remote.token':
      return 'Tunnel token'
    case 'remote.tokenSaved':
      return 'Saved'
    case 'remote.save':
      return 'Save'
    default:
      return key
  }
}

const emptyAdblock = (allowlist: string[]): AdblockState => ({
  enabled: true,
  rules: [],
  allowlist,
  blocked: 0,
  subscriptions: {
    lists: [
      {
        id: 'easylist',
        name: 'EasyList',
        url: 'https://example.test/easylist.txt',
        enabled: true,
        rules: 10,
        invalid: 0,
        updated: 1_700_000_000_000
      }
    ],
    updated: 1_700_000_000_000,
    failures: []
  }
})

const renderAdblock = (state: AdblockState): string =>
  renderToStaticMarkup(
    createElement(AdblockSettingsView, {
      state,
      read: true,
      draft: '',
      notice: '',
      refreshing: false,
      copy: adblockCopy('en'),
      t,
      onToggle: () => undefined,
      onToggleList: () => undefined,
      onRefresh: () => undefined,
      onDraftChange: () => undefined,
      onAddSite: () => undefined,
      onRemoveSite: () => undefined
    } as AdblockSettingsViewProps)
  )

test('R1: a disabled ghost uses full-opacity faint ink and keeps at least 3:1 on the card', () => {
  const css = read('src/renderer/src/styles.css')
  const ghost = rule(css, '.ghost:disabled')
  assert.match(ghost, /color:\s*var\(--ink-faint\)/)
  assert.match(ghost, /opacity:\s*1/, 'a disabled ghost must not be dimmed with 40% opacity')
  assert.match(ghost, /border-color:\s*var\(--separator\)/)

  const light = blockTokens(css, ':root')
  const dark = blockTokens(css, "[data-theme='dark']")
  for (const [label, block] of [['light', light], ['dark', dark]] as const) {
    const ratio = contrast(tokenValue(block, '--ink-faint'), tokenValue(block, '--surface-raised'))
    assert.ok(ratio >= 3, `${label} disabled ghost label contrast ${ratio.toFixed(2)}:1 is under 3:1`)
  }

  const reset = rule(css, ".settings-reset-page[aria-disabled='true']")
  assert.match(reset, /color:\s*var\(--ink-faint\)/)
  assert.match(reset, /opacity:\s*1/, 'the no-op page reset keeps a readable label while it holds focus')
})

test('R2: narrow keeps one visible pane heading beside the reset action', () => {
  const css = read('src/renderer/src/styles.css')
  const narrow = /@media \(max-width: 860px\)\s*\{([\s\S]*?)\n\}/.exec(css)
  assert.ok(narrow, 'missing the narrow settings media query')
  assert.match(narrow[1], /\.settings-pane-title\s*\{\s*display:\s*block;/)
  assert.ok(!/\.settings-pane-title\s*\{[^}]*display:\s*none/.test(narrow[1]), 'narrow must not hide the pane name')
  assert.match(narrow[1], /\.settings-pane-head-row\s*\{[^}]*justify-content:\s*space-between/)
  assert.match(narrow[1], /\.settings-pane-title\s*\{[^}]*white-space:\s*nowrap/)
})

test('R3: the browsing hidden-sites and adblock exception empty states use the shared skeleton', () => {
  const browsing = renderToStaticMarkup(createElement(SelectionSettings))
  assert.match(browsing, /class="settings-empty-state"/)
  assert.match(browsing, /class="settings-empty-state-title"/)
  assert.ok(browsing.includes(settingsB7Copy('zh-CN').hiddenSitesTitle) || browsing.includes(settingsB7Copy('en').hiddenSitesTitle))
  assert.ok(!browsing.includes('class="settings-status"'), 'the one-line text fallback is gone')

  const empty = renderAdblock(emptyAdblock([]))
  assert.match(empty, /class="settings-empty-state"/)
  assert.match(empty, /No site exceptions yet/)
  assert.ok(empty.includes(adblockCopy('en').exceptionsBody))
  assert.ok(!empty.includes('adblock-empty'), 'the plain list item fallback is gone')

  const withSite = renderAdblock(emptyAdblock(['example.com']))
  assert.ok(!withSite.includes('class="settings-empty-state"'))
  assert.match(withSite, /class="adblock-item"/)
})

test('R4: the tunnel group explains off vs on, stays editable when off and locks while on', () => {
  const off = renderToStaticMarkup(
    createElement(RemoteTunnelGroup, {
      enabled: false,
      busy: false,
      tunnel: 'named',
      hostname: 'aster.example.com',
      tunnelToken: '',
      hasTunnelToken: false,
      copy: remoteKeysCopy('en'),
      t,
      onTunnel: () => undefined,
      onHostname: () => undefined,
      onToken: () => undefined,
      onSave: () => undefined
    })
  )
  assert.match(off, /role="group"/)
  assert.match(off, /aria-describedby="remote-tunnel-hint"/)
  assert.match(off, /id="remote-tunnel-hint"[^>]*>Remote access is off\. These settings are saved on this computer and take effect when you turn it on\.</)
  assert.equal((off.match(/disabled=""/g) ?? []).length, 0, 'off: tunnel controls stay editable')
  assert.match(off, /<button class="primary"[^>]*>Save<\/button>/)

  const on = renderToStaticMarkup(
    createElement(RemoteTunnelGroup, {
      enabled: true,
      busy: false,
      tunnel: 'named',
      hostname: 'aster.example.com',
      tunnelToken: '',
      hasTunnelToken: false,
      copy: remoteKeysCopy('en'),
      t,
      onTunnel: () => undefined,
      onHostname: () => undefined,
      onToken: () => undefined,
      onSave: () => undefined
    })
  )
  assert.match(on, /aria-describedby="remote-tunnel-hint"/)
  assert.match(on, /id="remote-tunnel-hint"[^>]*>Remote access is on\. Turn it off first to change the tunnel settings\.</)
  assert.equal((on.match(/disabled=""/g) ?? []).length, 3, 'on: tunnel, hostname and token are locked')
  assert.ok(!on.includes('>Save</button>'), 'on: the save action is hidden')

  assert.ok(remoteKeysCopy('zh-CN').tunnelHintOff.includes('远程访问未开启'))
  assert.ok(remoteKeysCopy('zh-CN').tunnelHintOn.includes('远程访问已开启'))
})

test('R5: standalone inputs in the settings pane share the 36px field height while buttons stay 34px', () => {
  const css = read('src/renderer/src/styles.css')
  const shared = rule(css, '.ghost, .primary, .field-control')
  assert.match(shared, /height:\s*34px/)
  assert.match(rule(css, '.settings-pane .field-control'), /height:\s*36px/)
  assert.match(rule(css, '.settings-dialog .field-control'), /min-height:\s*calc\(36px \* var\(--ui-scale\)\)/)
  assert.match(clean(css), /\.settings-pane \.field > input,\n\.settings-pane \.field > select \{[^}]*height:\s*36px/)
})
