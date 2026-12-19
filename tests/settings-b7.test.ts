import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

import { settingsB7Copy } from '../src/renderer/src/copy/settings-b7.js'
import { SettingsEmptyState } from '../src/renderer/src/settings-empty-state.js'

const ROOT = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const read = (relative: string): string => readFileSync(join(ROOT, relative), 'utf8').replace(/\r\n/g, '\n')

const rule = (css: string, selector: string): string => {
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '')
  const pattern = new RegExp('(?:^|\\})\\s*' + selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^{}]*)\\}')
  const match = pattern.exec(clean)
  assert.ok(match, `missing CSS rule: ${selector}`)
  return match[1].replace(/\s+/g, ' ').trim()
}

test('B7: one SettingsEmptyState skeleton has icon, title, body and at most one primary button', () => {
  const without = renderToStaticMarkup(
    createElement(SettingsEmptyState, { icon: 'i', title: 'Title', body: 'Body sentence.' })
  )
  assert.match(without, /class="settings-empty-state"/)
  assert.match(without, /settings-empty-state-icon/)
  assert.match(without, /settings-empty-state-title">Title</)
  assert.match(without, /settings-empty-state-body">Body sentence\.</)
  assert.equal((without.match(/<button/g) ?? []).length, 0, 'no-action empty state rendered a button')

  const withAction = renderToStaticMarkup(
    createElement(SettingsEmptyState, {
      icon: 'i',
      title: 'Title',
      body: 'Body sentence.',
      action: { label: 'Do it', onClick: () => undefined }
    })
  )
  assert.equal((withAction.match(/<button/g) ?? []).length, 1, 'empty state must allow at most one action button')
  assert.match(withAction, /class="primary settings-empty-state-action"/)
  assert.match(withAction, />Do it</)
})

test('B7: all four empty-state pages use the shared component with icon, title and body', () => {
  const pages = [
    'src/renderer/src/signins-settings.tsx',
    'src/renderer/src/extensions-settings.tsx',
    'src/renderer/src/permissions-view.tsx',
    'src/renderer/src/schedule-view.tsx',
    'src/renderer/src/repeatable-tasks-view.tsx'
  ]
  for (const page of pages) {
    const source = read(page)
    assert.match(source, /<SettingsEmptyState/, `${page} does not use SettingsEmptyState`)
    assert.match(source, /icon=\{/, `${page} has no empty-state icon`)
    assert.match(source, /title=/, `${page} has no empty-state title`)
    assert.match(source, /body=/, `${page} has no empty-state body`)
  }
  assert.ok(!read('src/renderer/src/signins-settings.tsx').includes('className="signins-empty"'))
  assert.ok(!read('src/renderer/src/extensions-settings.tsx').includes('className="extensions-empty"'))
  assert.ok(!read('src/renderer/src/permissions-view.tsx').includes('className="permissions-empty"'))
  assert.ok(!read('src/renderer/src/schedule-view.tsx').includes('className="skills-empty"'))
  assert.ok(!read('src/renderer/src/repeatable-tasks-view.tsx').includes('className="skills-empty"'))
})

test('B7: the empty-state and loading copy exists in both languages', () => {
  const zh = settingsB7Copy('zh-CN')
  const en = settingsB7Copy('en')
  assert.deepEqual(Object.keys(zh).sort(), Object.keys(en).sort())
  for (const key of ['signinsTitle', 'extensionsTitle', 'permissionsTitle', 'scheduleBody', 'repeatableBody', 'routesFormat'] as const) {
    assert.ok(zh[key].trim().length > 0, `zh ${key} is empty`)
    assert.ok(en[key].trim().length > 0, `en ${key} is empty`)
  }
  assert.ok(zh.routesPlaceholder.includes('->') && en.routesPlaceholder.includes('->'))
})

test('B7: the browser lookup has a visible spinner and reduced motion stops it still visible', () => {
  const panel = read('src/renderer/src/import-panel.tsx')
  assert.match(panel, /className="settings-loading" role="status"/)
  assert.match(panel, /className="settings-spinner"/)
  assert.match(panel, /t\('import\.readingSources'\)/)
  const css = read('src/renderer/src/styles.css')
  const spinner = [...css.matchAll(/(?:^|\})\s*\.settings-spinner\s*\{([^{}]*)\}/g)]
    .map((match) => match[1].replace(/\s+/g, ' ').trim())
    .find((body) => body.includes('aspect-ratio'))
  assert.ok(spinner, 'missing base .settings-spinner rule')
  assert.match(spinner, /aspect-ratio:\s*1/)
  assert.ok(!/(?:^|[;\s])height\s*:/.test(spinner), 'spinner must not add a height rule outside row-units')
  assert.match(css, /@keyframes settings-spin/)
  const reduced = /@media \(prefers-reduced-motion: reduce\)\s*\{([\s\S]*?)\n\}/.exec(css)
  assert.ok(reduced, 'missing reduced-motion block')
  assert.match(reduced[1], /\.settings-spinner\s*\{\s*animation:\s*none\s*!important;\s*\}/)
})

test('B7: the link-routes textarea has a non-empty placeholder and visible format line', () => {
  const behaviour = read('src/renderer/src/behaviour-settings.tsx')
  assert.match(behaviour, /placeholder=\{copy\.routesPlaceholder\}/)
  assert.match(behaviour, /<p className="hint">\{copy\.routesFormat\}<\/p>/)
  const zh = settingsB7Copy('zh-CN')
  const en = settingsB7Copy('en')
  assert.ok(zh.routesPlaceholder.trim().length > 0 && en.routesPlaceholder.trim().length > 0)
})
