import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

/**
 * @kind regression
 *
 * Settings page cut 8 (#253): dark-mode surface hierarchy (B5), field width and truncation (B11),
 * and the armed key button keeping its wash while the pointer still rests on it.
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

const block = (css: string, selector: string): string => {
  const pattern = new RegExp(selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^{}]*)\\}')
  const match = pattern.exec(clean(css))
  assert.ok(match, `missing CSS block: ${selector}`)
  return match[1]
}

const hex = (blockText: string, name: string): string => {
  const match = new RegExp(name.replace(/-/g, '\\-') + '\\s*:\\s*(#[0-9a-fA-F]{6})').exec(blockText)
  assert.ok(match, `missing token ${name}`)
  return match[1]
}

const declaration = (blockText: string, name: string): string => {
  const match = new RegExp(name.replace(/-/g, '\\-') + '\\s*:\\s*([^;]+);').exec(blockText)
  assert.ok(match, `missing declaration ${name}`)
  return match[1].replace(/\s+/g, ' ').trim()
}

const luminance = (value: string): number => {
  const channels = [1, 3, 5].map((index) => parseInt(value.slice(index, index + 2), 16) / 255)
  const linear = channels.map((channel) => (channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4))
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2]
}

const contrast = (a: string, b: string): number => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (hi + 0.05) / (lo + 0.05)
}

test('B5: the dark card reads as a distinct layer above the pane and every ink tier stays readable on it', () => {
  const css = read('src/renderer/src/styles.css')
  const dark = block(css, "[data-theme='dark']")
  const card = hex(dark, '--surface-raised')
  const pane = hex(dark, '--surface')
  const panel = hex(dark, '--surface-secondary')

  const cardOnPane = contrast(card, pane)
  const cardOnPanel = contrast(card, panel)
  assert.ok(cardOnPane >= 1.3, `dark card vs pane is ${cardOnPane.toFixed(2)}:1, under the 1.3:1 floor`)
  assert.ok(cardOnPanel >= 1.3, `dark card vs panel is ${cardOnPanel.toFixed(2)}:1, under the 1.3:1 floor`)

  for (const tier of ['--ink', '--ink-muted', '--ink-faint']) {
    const ratio = contrast(hex(dark, tier), card)
    assert.ok(ratio >= 4.5, `${tier} on dark --surface-raised is ${ratio.toFixed(2)}:1, under AA`)
  }
  // The faint tier is the one that drops when the card is lightened; pin its floor on both grounds.
  assert.ok(contrast(hex(dark, '--ink-faint'), pane) >= 4.5, '--ink-faint on dark --surface fell under AA')
})

test('B5: the light card keeps its separation and gains a 1px separator edge; dark gets the same edge', () => {
  const css = read('src/renderer/src/styles.css')
  const light = block(css, ':root')
  const lightStep = contrast(hex(light, '--surface-raised'), hex(light, '--surface-secondary'))
  assert.ok(lightStep >= 1.09, `light card vs pane dropped to ${lightStep.toFixed(2)}:1`)

  const card = rule(css, '.settings-card')
  assert.match(card, /border:\s*1px solid var\(--separator\)/, 'the card lost its 1px separator edge')
  assert.match(card, /background:\s*var\(--surface-raised\)/, 'the card no longer paints the raised surface')
})

test('B5: the dark border ladder mirrors the light card steps so the separator edge is visible in both modes', () => {
  const css = read('src/renderer/src/styles.css')
  const dark = block(css, "[data-theme='dark']")
  const card = hex(dark, '--surface-raised')
  const separator = contrast(hex(dark, '--separator'), card)
  const border = contrast(hex(dark, '--border'), card)
  const strong = contrast(hex(dark, '--border-strong'), card)
  assert.ok(separator >= 1.25, `dark separator on card is ${separator.toFixed(2)}:1; the 1px card edge disappears`)
  assert.ok(border > separator, 'dark --border no longer sits above --separator on a card')
  assert.ok(strong > border, 'dark --border-strong no longer sits above --border on a card')
})

test('B5: the floating shadow is a contact edge plus a wide lift in both modes', () => {
  const css = read('src/renderer/src/styles.css')
  const light = block(css, ':root')
  const dark = block(css, "[data-theme='dark']")
  const topLevel = (value: string): string[] => {
    const parts: string[] = []
    let depth = 0
    let start = 0
    for (let i = 0; i < value.length; i += 1) {
      if (value[i] === '(') depth += 1
      else if (value[i] === ')') depth -= 1
      else if (value[i] === ',' && depth === 0) {
        parts.push(value.slice(start, i).trim())
        start = i + 1
      }
    }
    parts.push(value.slice(start).trim())
    return parts
  }
  for (const [label, body] of [['light', light], ['dark', dark]] as const) {
    const deep = declaration(body, '--shadow-deep')
    const layers = topLevel(deep)
    assert.equal(layers.length, 2, `${label} --shadow-deep is ${layers.length} layer(s), not a contact edge plus a lift`)
    assert.match(layers[0], /^0 1px 3px /, `${label} --shadow-deep first layer is not the tight contact edge`)
    assert.match(layers[1], /^0 8px 24px /, `${label} --shadow-deep second layer is not the wide falloff`)
  }
  assert.match(rule(css, '.dialog'), /box-shadow:\s*var\(--shadow-deep\)/)
})

test('B5: the generated-page palette copy carries the same dark surfaces, borders and inks', () => {
  const css = read('src/renderer/src/styles.css')
  const dark = block(css, "[data-theme='dark']")
  const page = read('src/main/protocol/page-tokens.ts')
  const darkBlock = /@media \(prefers-color-scheme: dark\)\s*\{\s*:root\s*\{([\s\S]*?)\n\s{4}\}/.exec(page)
  assert.ok(darkBlock, 'missing the dark token block in page-tokens.ts')
  for (const token of ['--surface', '--surface-secondary', '--surface-raised', '--border', '--border-strong', '--separator', '--ink', '--ink-muted', '--ink-faint']) {
    assert.equal(hex(darkBlock[1], token), hex(dark, token), `page-tokens.ts dark ${token} drifted from styles.css`)
  }
})

test('B11: URL and path rows get a control column of at least 360px and stack full width when narrow', () => {
  const css = read('src/renderer/src/styles.css')
  const wide = rule(css, '.settings-pane .field.field-wide')
  assert.match(wide, /grid-template-columns:\s*minmax\(0, 1fr\) minmax\(360px, 2fr\)/)
  const input = rule(css, '.settings-pane .field.field-wide > input')
  assert.match(input, /min-width:\s*360px/)

  const narrow = /@media \(max-width: 860px\)\s*\{([\s\S]*?)\n\}/.exec(clean(css))
  assert.ok(narrow, 'missing the narrow settings media query')
  assert.match(
    narrow[1],
    /\.settings-pane \.field\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\) minmax\(220px, 1fr\);/,
    'the narrow control column is still under 220px'
  )
  assert.match(
    narrow[1],
    /\.settings-pane \.field\.field-wide\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\);\s*row-gap:\s*8px;\s*\}/,
    'the narrow URL/path row does not stack full width'
  )
  assert.match(
    narrow[1],
    /\.settings-pane \.field\.field-wide > input\s*\{\s*grid-column:\s*1;\s*grid-row:\s*2;\s*min-width:\s*0;\s*\}/,
    'the narrow URL/path input still sits in the second column or keeps its 360px floor'
  )
})

test('B11: hints wrap instead of truncating with an ellipsis', () => {
  const css = read('src/renderer/src/styles.css')
  const hint = rule(css, '.hint')
  assert.match(hint, /white-space:\s*normal/)
  assert.match(hint, /overflow-wrap:\s*anywhere/)
  assert.ok(!hint.includes('nowrap'), 'the hint still forces one line')
  assert.ok(!hint.includes('text-overflow'), 'the hint still clips with an ellipsis')
  assert.ok(!/overflow:\s*hidden/.test(hint), 'the hint still clips its overflow')
})

test('B11: the URL and hostname rows carry the wide field class', () => {
  const cases: Array<[string, RegExp]> = [
    ['src/renderer/src/settings.tsx', /className="field field-wide">\s*<span title=\{t\('settings\.newTabHint'\)\}/],
    ['src/renderer/src/settings.tsx', /className="field field-wide">\s*<span>\{t\('settings\.homepage'\)\}/],
    ['src/renderer/src/update-settings.tsx', /className="field field-wide">\s*<span title=\{t\('update\.feedHint'\)\}/],
    ['src/renderer/src/provider-settings.tsx', /className="field field-wide">\s*<span>\{t\('provider\.baseUrl'\)\}/],
    ['src/renderer/src/proxy-settings.tsx', /className="field field-wide">\s*<span>\{text\(zh, 'PAC 地址', 'PAC URL'\)\}/],
    ['src/renderer/src/proxy-settings.tsx', /className="field field-wide">\s*<span>\{text\(zh, '跳过以下主机', 'Bypass hosts'\)\}/],
    ['src/renderer/src/remote-settings.tsx', /className="field field-wide">\s*<span>\{t\('remote\.publicUrl'\)\}/],
    ['src/renderer/src/remote-settings.tsx', /className="field field-wide">\s*<span>\{t\('remote\.localUrl'\)\}/],
    ['src/renderer/src/remote-settings.tsx', /className="field field-wide">\s*<span>\{t\('remote\.hostname'\)\}/]
  ]
  for (const [file, pattern] of cases) {
    assert.match(read(file), pattern, `${file} has a URL/path row without the field-wide class`)
  }
})
