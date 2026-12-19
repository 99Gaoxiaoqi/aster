/**
 * @kind regression
 *
 * Settings › Privacy, adblock subscriptions (#258): the master switch gates the subscription
 * checkboxes, failed lists are marked in their own rows with a retry action, the refresh action
 * and the summary are separate rows, and a refresh owns a visible busy state while it runs.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { AdblockSettingsView, runAdblockRefresh } from '../src/renderer/src/adblock-settings.js'
import type { AdblockSettingsViewProps } from '../src/renderer/src/adblock-settings.js'
import { adblockCopy } from '../src/renderer/src/copy/adblock-copy.js'
import type { AdblockListStatus, AdblockReport as AdblockState } from '../src/shared/types.js'

const ROOT = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const read = (relative: string): string => readFileSync(join(ROOT, relative), 'utf8').replace(/\r\n/g, '\n')

const t = (key: string, params?: Record<string, string | number>): string => {
  switch (key) {
    case 'adblock.section':
      return 'Ad blocking'
    case 'adblock.enable':
      return 'Enable ad blocking'
    case 'adblock.notRead':
      return 'Current settings not read yet'
    case 'adblock.off':
      return 'Ad blocking is off'
    case 'adblock.unwired':
      return 'On, but not connected to the network layer'
    case 'adblock.blocked':
      return `Blocked ${String(params?.count ?? 0)} requests`
    case 'adblock.lists':
      return 'Subscriptions'
    case 'adblock.listRules':
      return `${String(params?.count ?? 0)} rules`
    case 'adblock.listNever':
      return 'Not downloaded yet'
    case 'adblock.refreshLists':
      return 'Refresh lists'
    case 'adblock.listsUpdated':
      return `Last updated: ${String(params?.date ?? '')}`
    case 'adblock.sitePlaceholder':
      return 'Sites allowed to show ads'
    case 'adblock.addException':
      return 'Add exception'
    case 'adblock.remove':
      return 'Remove'
    case 'adblock.noExceptions':
      return 'No site exceptions yet'
    default:
      return key
  }
}

const list = (id: string, name: string, rules: number, updated: number | null): AdblockListStatus => ({
  id,
  name,
  url: `https://example.test/${id}.txt`,
  enabled: true,
  rules,
  invalid: 0,
  updated
})

const base = (over: Partial<AdblockState> = {}): AdblockState => ({
  enabled: true,
  rules: [],
  allowlist: [],
  blocked: 0,
  subscriptions: {
    lists: [
      list('easylist', 'EasyList', 10, 1_700_000_000_000),
      list('easyprivacy', 'EasyPrivacy', 20, 1_700_000_100_000)
    ],
    updated: 1_700_000_000_000,
    failures: []
  },
  ...over
})

const renderView = (over: Partial<AdblockSettingsViewProps> = {}): string =>
  renderToStaticMarkup(
    createElement(AdblockSettingsView, {
      state: base(),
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
      onRemoveSite: () => undefined,
      ...over
    })
  )

test('master switch off disables every subscription checkbox and links the muted hint to the group', () => {
  const html = renderView({ state: base({ enabled: false }) })
  assert.match(html, /role="group"/)
  assert.match(html, /aria-describedby="adblock-lists-disabled"/)
  assert.match(
    html,
    /<p id="adblock-lists-disabled" class="adblock-status adblock-disabled-hint">Turn on ad blocking to manage subscription lists<\/p>/
  )
  assert.equal((html.match(/type="checkbox"/g) ?? []).length, 3, 'the master switch and two list checkboxes render')
  assert.equal((html.match(/<input type="checkbox"[^>]*disabled=""/g) ?? []).length, 2, 'both list checkboxes are disabled')
  assert.equal((html.match(/data-disabled="true"/g) ?? []).length, 2)
  const firstCheckbox = /<input type="checkbox"[^>]*>/.exec(html)?.[0] ?? ''
  assert.ok(!firstCheckbox.includes('disabled='), 'the master switch itself stays usable')

  const on = renderView({ state: base({ enabled: true }) })
  assert.equal((on.match(/<input type="checkbox"[^>]*disabled=""/g) ?? []).length, 0, 'turning the master switch on makes the lists selectable')
  assert.ok(!on.includes('adblock-lists-disabled'))
  assert.ok(!on.includes('data-disabled="true"'))

  const css = read('src/renderer/src/styles.css')
  assert.match(css, /\.adblock-sub-label\[data-disabled='true'\] \{ color: var\(--ink-muted\); \}/)
  const disabledRule = /\.adblock-sub-label\[data-disabled='true'\] \{([^}]*)\}/.exec(css)
  assert.ok(disabledRule !== null)
  assert.ok(!disabledRule[1].includes('opacity'), 'disabled text must not be dimmed with opacity')
})

test('unknown/unread state keeps the old notice and does not pretend to have subscription data', () => {
  const unread = renderView({
    read: false,
    state: base({ subscriptions: { lists: [], updated: null, failures: [] } })
  })
  assert.match(unread, /Current settings not read yet/)
  assert.ok(!unread.includes('adblock-lists-disabled'))
  assert.ok(!unread.includes('adblock-sub-row'))
})

test('failures mark only their own list rows on first render and offer an inline retry', () => {
  const html = renderView({
    state: base({ subscriptions: { ...base().subscriptions, failures: ['easylist'] } })
  })
  const rows = [...html.matchAll(/<div class="adblock-row adblock-sub-row">([\s\S]*?)<\/div>/g)].map((match) => match[1])
  assert.equal(rows.length, 2)
  assert.ok(rows[0].includes('EasyList'))
  assert.ok(rows[0].includes('Last refresh failed · still using the previous copy'))
  assert.ok(rows[0].includes('adblock-retry'))
  assert.ok(rows[0].includes('>Retry<'))
  assert.ok(rows[1].includes('EasyPrivacy'))
  assert.ok(!rows[1].includes('Last refresh failed'))
  assert.ok(!rows[1].includes('adblock-retry'))
  assert.equal((html.match(/Last refresh failed/g) ?? []).length, 1)
  assert.equal((html.match(/class="ghost adblock-retry"/g) ?? []).length, 1)
  assert.ok(!html.includes('role="alert"'), 'a persistent failure marker is not an alert on mount')
  assert.match(html, /Last updated: [\s\S]*? · 1 list\(s\) failed to refresh last time/)

  const clean = renderView()
  assert.ok(!clean.includes('Last refresh failed'))
  assert.ok(!clean.includes('adblock-retry'))
  assert.ok(!clean.includes('failed to refresh last time'))
  assert.match(read('src/renderer/src/styles.css'), /\.adblock-failure \{[^}]*color: var\(--danger-text\)/)
})

test('refresh control and summary status sit in separate rows, and the list heading is alone', () => {
  const html = renderView()
  const title = /<p id="adblock-lists-title" class="adblock-status">Subscriptions<\/p>/.exec(html)
  assert.ok(title, 'the list heading row carries only the heading')
  const refresh = /<div class="adblock-refresh"><button[^>]*>Refresh lists<\/button><\/div>/.exec(html)
  assert.ok(refresh, 'refresh has its own action row')
  const summary = /<p class="adblock-status adblock-summary">([\s\S]*?)<\/p>/.exec(html)
  assert.ok(summary, 'the summary is its own status line')
  assert.ok(!refresh[0].includes('Last updated'))
  assert.ok(!refresh[0].includes('Not downloaded yet'))
  assert.ok(!summary[1].includes('<button'))
  assert.ok(html.indexOf('id="adblock-lists-title"') < html.indexOf('EasyList'))
  assert.ok(html.indexOf('adblock-refresh') < html.indexOf('adblock-summary'))
  assert.match(html, /EasyList[\s\S]*?10 rules · Updated /)
  assert.match(html, /EasyPrivacy[\s\S]*?20 rules · Updated /)
  assert.match(summary[1], /Last updated: /)
})

test('refreshing disables both actions, shows the busy label and marks the subscription group busy', () => {
  const busy = renderView({
    refreshing: true,
    state: base({ subscriptions: { ...base().subscriptions, failures: ['easylist'] } })
  })
  assert.match(busy, /<div class="adblock-lists"[^>]*aria-busy="true"/)
  assert.equal((busy.match(/<button[^>]*disabled=""/g) ?? []).length, 2)
  assert.equal((busy.match(/Refreshing…/g) ?? []).length, 2)
  assert.ok(!busy.includes('>Refresh lists<'))
  assert.ok(!busy.includes('>Retry<'))

  const idle = renderView({
    refreshing: false,
    state: base({ subscriptions: { ...base().subscriptions, failures: ['easylist'] } })
  })
  assert.ok(!idle.includes('aria-busy='))
  assert.match(idle, />Refresh lists</)
  assert.match(idle, />Retry</)
})

test('a refresh applies the returned report, separates list failures from save failures, and updates the time', async () => {
  const updatedAt = 1_700_000_200_000
  const next = base({
    subscriptions: {
      ...base().subscriptions,
      updated: updatedAt,
      failures: ['easylist']
    }
  })
  const calls: string[] = []
  let applied: AdblockState | undefined
  const result = await runAdblockRefresh(
    async () => {
      calls.push('refresh')
      return next
    },
    (value) => {
      applied = value
      calls.push('state')
    },
    () => calls.push('listFailed'),
    () => calls.push('saveFailed')
  )
  assert.equal(result, next)
  assert.equal(applied, next)
  assert.deepEqual(calls, ['refresh', 'state', 'listFailed'])

  const after = renderView({ state: next })
  assert.ok(after.includes(new Date(updatedAt).toLocaleString()))
  const afterRows = [...after.matchAll(/<div class="adblock-row adblock-sub-row">([\s\S]*?)<\/div>/g)].map((match) => match[1])
  assert.ok(afterRows[0].includes('EasyList') && afterRows[0].includes('Last refresh failed'))
  assert.ok(afterRows[1].includes('EasyPrivacy') && !afterRows[1].includes('Last refresh failed'))

  const failedCalls: string[] = []
  const failedResult = await runAdblockRefresh(
    async () => {
      throw new Error('offline')
    },
    () => failedCalls.push('state'),
    () => failedCalls.push('listFailed'),
    () => failedCalls.push('saveFailed')
  )
  assert.equal(failedResult, undefined)
  assert.deepEqual(failedCalls, ['saveFailed'])

  const source = read('src/renderer/src/adblock-settings.tsx')
  assert.match(source, /const \[refreshing, setRefreshing\] = useState\(false\)/)
  assert.match(source, /if \(refreshing\) return/)
  assert.match(source, /setRefreshing\(true\)/)
  assert.match(source, /runAdblockRefresh\(/)
  assert.match(source, /\.finally\(\(\) => setRefreshing\(false\)\)/)
})

test('new adblock copy has both languages, matching placeholders and non-empty sentences', () => {
  const zh = adblockCopy('zh-CN')
  const en = adblockCopy('en')
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  for (const key of Object.keys(zh) as Array<keyof typeof zh>) {
    assert.ok(zh[key].trim().length > 0, `zh ${key} is empty`)
    assert.ok(en[key].trim().length > 0, `en ${key} is empty`)
    assert.notEqual(zh[key], en[key], `${key} was not translated`)
    assert.deepEqual(
      [...zh[key].matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort(),
      [...en[key].matchAll(/\{(\w+)\}/g)].map((match) => match[1]).sort(),
      `${key} placeholders disagree`
    )
  }
  assert.match(zh.disabledHint, /开启广告拦截/)
  assert.match(en.disabledHint, /Turn on ad blocking/)
  assert.match(zh.rowFailed, /旧副本/)
  assert.match(en.rowFailed, /previous copy/)
  assert.match(zh.refreshing, /正在刷新/)
  assert.match(en.refreshing, /Refreshing/)
})
