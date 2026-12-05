#!/usr/bin/env node
/**
 * Inventory of the design tokens Aster's stylesheet actually uses, one category at a time.
 *
 * Why this exists next to `style-metrics.mjs`: that file answers "how many radii / font sizes /
 * colour literals" in four lines, which is enough to see a number move and not enough to see
 * *what* moved. This one resolves `var(--token)` back to the length it renders as, groups the
 * values by property, and names every value that is off the ladder - so "13 spacing kinds" can
 * be turned into "these five are rungs, these eight are the drift".
 *
 * Three rules keep the report honest:
 *
 *   1. Values are resolved through the token block. A spacing written `var(--pad-row)` is
 *      reported as the length it renders as, because the question is which lengths are on
 *      screen, not how a rule happened to be typed.
 *   2. Font-relative lengths (`em`, `rem`) are reported as their own class. They scale with the
 *      text, which is why they exist; converting them to px would be a regression that looks
 *      like tidiness.
 *   3. The ladder, the type steps and the radius steps are constants below, and the gate
 *      (`tests/design-tokens.test.ts`, `tests/style-ladder.test.ts`) imports the same lists.
 *      A reviewer can disagree with a rung here and see exactly which declarations it governs.
 *
 * Usage:
 *   node scripts/style-audit.mjs                 # human report
 *   node scripts/style-audit.mjs --json          # machine report
 *   node scripts/style-audit.mjs --file <path>   # audit another stylesheet
 *
 * Exit codes: 0 measured, 2 could not measure (missing/unreadable file). Never a verdict: an
 * outlier is a question ("is this a system?"), not an answer. The gates are where it becomes
 * a failure.
 */
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  declarations,
  FONT_STEPS,
  LADDER,
  PAGE_FONT_STEPS,
  RADIUS_STEPS,
  resolveValue,
  scaledFontSize,
  tokenValues,
} from './check-tokens.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const args = process.argv.slice(2)
const asJson = args.includes('--json')
const fileIndex = args.indexOf('--file')
const target = fileIndex === -1
  ? path.join(ROOT, 'src', 'renderer', 'src', 'styles.css')
  : path.resolve(args[fileIndex + 1] ?? '')

/** The shell's type scale: three UI steps, each multiplied by --font-scale. */
const TYPE_STEPS = FONT_STEPS

/** Radius values that are a shape rather than a step. */
const SHAPES = ['50%']

/** Pills are registered in check-tokens.mjs; this audit only needs the value they all share. */
const PILL = '999px'

if (!existsSync(target)) {
  console.error(`cannot audit: ${target} does not exist`)
  process.exit(2)
}

const text = readFileSync(target, 'utf8')
const decls = declarations(text)
const tokens = tokenValues(text)

const px = (token) => {
  const match = /^(-?\d+(?:\.\d+)?)px$/.exec(token)
  return match === null ? null : Number(match[1])
}

const splitValue = (value) =>
  value
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 0)

const groupCounts = (entries) => {
  const counts = new Map()
  for (const entry of entries) counts.set(entry, (counts.get(entry) ?? 0) + 1)
  return [...counts.entries()]
    .sort((a, b) => parseFloat(a[0]) - parseFloat(b[0]) || a[0].localeCompare(b[0]))
    .map(([value, count]) => ({ value, count }))
}

const countProperty = (propertyPattern) =>
  groupCounts(
    decls
      .filter((decl) => propertyPattern.test(decl.property))
      .flatMap((decl) => splitValue(decl.value).filter((token) => token !== '!important')),
  )

/* ------------------------------------------------------------------
   Type
   ------------------------------------------------------------------ */
const typeRows = decls
  .filter((decl) => decl.property === 'font-size')
  .map((decl) => {
    const resolved = resolveValue(decl.value, tokens)
    const scaled = resolved === null ? null : scaledFontSize(resolved, tokens)
    const step = scaled ?? (resolved === null ? decl.value : splitValue(resolved)[0] ?? resolved)
    return {
      selector: decl.selector,
      line: decl.line,
      value: decl.value,
      step,
      scaled: scaled !== null,
      onScale: TYPE_STEPS.includes(step) || PAGE_FONT_STEPS.includes(step),
    }
  })
const typeByStep = groupCounts(typeRows.map((row) => row.step))
const typeOutliers = typeRows.filter((row) => !row.onScale)
/** A step written without the scale is legal CSS but the wrong mechanism: it ignores --font-scale. */
const typeUnscaled = typeRows.filter((row) => !row.scaled)

/* ------------------------------------------------------------------
   Spacing: resolved through the token block, so a named rhythm is its length.
   ------------------------------------------------------------------ */
const spacing = (propertyPattern) => {
  const entries = []
  const relative = []
  const unresolvable = []
  for (const decl of decls) {
    if (!propertyPattern.test(decl.property)) continue
    for (const raw of splitValue(decl.value)) {
      if (raw === '!important') continue
      if (raw === '0' || raw === 'auto') continue
      if (/^-?(?:\d+(?:\.\d+)?|\.\d+)(?:em|rem)$/.test(raw)) {
        relative.push({ property: decl.property, value: raw, line: decl.line })
        continue
      }
      const resolved = resolveValue(raw, tokens)
      if (resolved === null) {
        unresolvable.push({ property: decl.property, value: raw, line: decl.line })
        continue
      }
      const parts = splitValue(resolved)
      for (const part of parts) {
        if (part === '0' || part === 'auto') continue
        entries.push({ property: decl.property, value: part, line: decl.line })
      }
    }
  }
  return { entries, relative, unresolvable }
}

const padding = spacing(/^padding(-(?:top|right|bottom|left))?$/)
const margin = spacing(/^margin(-(?:top|right|bottom|left))?$/)
const gap = spacing(/^(?:row-|column-)?gap$/)

const spacingReport = (group) => {
  const values = groupCounts(group.entries.map((entry) => entry.value))
  const outliers = values.filter((row) => {
    const number = px(row.value)
    return number === null || !LADDER.includes(number)
  })
  return {
    kinds: values.length,
    values,
    outliers,
    relative: group.relative.length,
    relativeValues: [...new Set(group.relative.map((entry) => entry.value))].sort(),
    unresolvable: group.unresolvable,
  }
}

const spacingAll = spacingReport({
  entries: [...padding.entries, ...margin.entries, ...gap.entries],
  relative: [...padding.relative, ...margin.relative, ...gap.relative],
  unresolvable: [...padding.unresolvable, ...margin.unresolvable, ...gap.unresolvable],
})

/* ------------------------------------------------------------------
   Radius
   ------------------------------------------------------------------ */
const radiusRows = decls
  .filter((decl) => /^border(-(?:top|right|bottom|left))?-radius$/.test(decl.property))
  .flatMap((decl) => {
    if (decl.property.startsWith('--')) return []
    const resolved = resolveValue(decl.value, tokens)
    const values = resolved === null ? [decl.value] : splitValue(resolved)
    return values.map((value) => ({ selector: decl.selector, line: decl.line, value }))
  })
const radiusValues = groupCounts(radiusRows.map((row) => row.value))
const isRadiusStep = (value) => RADIUS_STEPS.includes(value) || SHAPES.includes(value) || value === PILL || value === '0'
const radiusOutliers = radiusRows.filter((row) => !isRadiusStep(row.value))
const pillSelectors = [...new Set(radiusRows.filter((row) => row.value === PILL).map((row) => row.selector))]

/* ------------------------------------------------------------------
   Shadow, opacity, z-index
   ------------------------------------------------------------------ */
const shadowRows = decls
  .filter((decl) => decl.property === 'box-shadow')
  .map((decl) => ({ selector: decl.selector, line: decl.line, value: decl.value }))
const shadowTokens = groupCounts(
  shadowRows.flatMap((row) => [...row.value.matchAll(/var\(\s*(--shadow-[-\w]+)\s*\)/g)].map((match) => match[1])),
)
const shadowOffToken = shadowRows.filter((row) => {
  const usesToken = /var\(\s*--shadow-[-\w]+\s*\)/.test(row.value)
  const inset = /^inset\b/.test(row.value)
  return !usesToken && !inset
})

const opacityValues = groupCounts(
  decls.filter((decl) => decl.property === 'opacity').map((decl) => decl.value),
)
const zIndexValues = groupCounts(
  decls.filter((decl) => decl.property === 'z-index').map((decl) => decl.value),
)

/* ------------------------------------------------------------------
   Colour density
   ------------------------------------------------------------------ */
const hexTokens = decls
  .filter((decl) => decl.property.startsWith('--'))
  .flatMap((decl) => [...decl.value.matchAll(/#[0-9a-fA-F]{3,8}\b/g)].map((match) => ({ name: decl.property, hex: match[0].toLowerCase() })))
const families = new Map()
for (const { name } of hexTokens) {
  const family = /^--([a-z0-9]+)/.exec(name)?.[1] ?? name
  families.set(family, (families.get(family) ?? 0) + 1)
}
const colour = {
  // Same rule as style-metrics: every hex in the file with a valid length, comments included.
  hexTotal: (text.match(/#[0-9a-fA-F]{3,8}\b/g) ?? []).filter((token) => [4, 5, 7, 9].includes(token.length)).length,
  hexDistinct: new Set(
    (text.match(/#[0-9a-fA-F]{3,8}\b/g) ?? [])
      .filter((token) => [4, 5, 7, 9].includes(token.length))
      .map((token) => token.toLowerCase()),
  ).size,
  tokenHex: hexTokens.length,
  families: Object.fromEntries([...families.entries()].sort((a, b) => b[1] - a[1])),
  outsideTokens: decls.filter(
    (decl) => !decl.property.startsWith('--') && /#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|color)\(/.test(decl.value),
  ).length,
}

const varUses = (text.match(/var\(\s*--[a-z0-9-]+\s*\)/gi) ?? []).length
const varNames = new Set([...text.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((match) => match[1])).size

const report = {
  file: path.relative(ROOT, target).replaceAll(path.sep, '/'),
  bytes: Buffer.byteLength(text, 'utf8'),
  declarations: decls.length,
  type: {
    steps: TYPE_STEPS,
    pageSteps: PAGE_FONT_STEPS,
    kinds: typeByStep.length,
    values: typeByStep,
    scaled: typeRows.filter((row) => row.scaled).length,
    unscaled: typeRows.filter((row) => !row.scaled).length,
    unscaledRows: typeUnscaled.map((row) => ({ selector: row.selector, value: row.value, line: row.line })),
    outliers: typeOutliers,
  },
  spacing: {
    ladder: LADDER,
    kinds: spacingAll.kinds,
    values: spacingAll.values,
    outliers: spacingAll.outliers,
    relative: spacingAll.relative,
    relativeValues: spacingAll.relativeValues,
    unresolvable: spacingAll.unresolvable,
    padding: {
      kinds: groupCounts(padding.entries.map((entry) => entry.value)).length,
      values: groupCounts(padding.entries.map((entry) => entry.value)),
    },
    margin: {
      kinds: groupCounts(margin.entries.map((entry) => entry.value)).length,
      values: groupCounts(margin.entries.map((entry) => entry.value)),
    },
    gap: {
      kinds: groupCounts(gap.entries.map((entry) => entry.value)).length,
      values: groupCounts(gap.entries.map((entry) => entry.value)),
    },
  },
  radius: {
    steps: RADIUS_STEPS,
    kinds: radiusValues.length,
    values: radiusValues,
    outliers: radiusOutliers,
    pills: pillSelectors,
  },
  shadow: {
    declarations: shadowRows.length,
    tokens: shadowTokens,
    offToken: shadowOffToken,
  },
  opacity: { kinds: opacityValues.length, values: opacityValues },
  zIndex: { kinds: zIndexValues.length, values: zIndexValues },
  colour,
  varUses,
  varNames,
}

const problems = []
for (const [key, value] of Object.entries(report)) {
  if (value === undefined || value === null) problems.push(`${key} is ${value}`)
}
const fontDeclarations = decls.filter((decl) => decl.property === 'font-size').length
if (report.type.scaled + report.type.unscaled !== fontDeclarations) {
  problems.push(`type rows (${report.type.scaled + report.type.unscaled}) disagree with font-size declarations (${fontDeclarations})`)
}
if (report.spacing.kinds < Math.max(report.spacing.padding.kinds, report.spacing.margin.kinds, report.spacing.gap.kinds)) {
  problems.push('the spacing union is smaller than one of its parts')
}
const selfCheck = { ok: problems.length === 0, problems }

if (asJson) {
  console.log(JSON.stringify({ ...report, selfCheck }, null, 2))
  if (!selfCheck.ok) process.exit(1)
  process.exit(0)
}

const fmt = (rows) => rows.map((row) => `${row.value}x${row.count}`).join('  ') || '(none)'
const line = (label, value) => console.log(`  ${label.padEnd(22)}${value}`)

console.log(`style audit: ${report.file} (${report.bytes} B, ${report.declarations} declarations)\n`)

console.log('type')
line('steps', report.type.steps.join(' / '))
line('kinds', `${report.type.kinds}  ${fmt(report.type.values)}`)
line('scaled / raw', `${report.type.scaled} / ${report.type.unscaled}`)
line('raw steps', report.type.unscaledRows.length === 0 ? 'none' : report.type.unscaledRows.map((row) => `${row.selector} ${row.value} (line ${row.line})`).join(' | '))
line('off-scale', report.type.outliers.length === 0 ? 'none' : report.type.outliers.map((row) => `${row.selector} ${row.value} (line ${row.line})`).join(' | '))

console.log('\nspacing')
line('ladder', report.spacing.ladder.join(' / '))
line('kinds', `${report.spacing.kinds}  ${fmt(report.spacing.values)}`)
line('outliers', report.spacing.outliers.length === 0 ? 'none' : report.spacing.outliers.map((row) => row.value).join(' / '))
line('font-relative', report.spacing.relative === 0 ? 'none' : `${report.spacing.relative}  ${report.spacing.relativeValues.join(' ')}`)
line('unresolvable', report.spacing.unresolvable.length === 0 ? 'none' : report.spacing.unresolvable.map((row) => `${row.value} (line ${row.line})`).join(' | '))
line('padding', `${report.spacing.padding.kinds}  ${fmt(report.spacing.padding.values)}`)
line('margin', `${report.spacing.margin.kinds}  ${fmt(report.spacing.margin.values)}`)
line('gap', `${report.spacing.gap.kinds}  ${fmt(report.spacing.gap.values)}`)

console.log('\nradius')
line('steps', report.radius.steps.join(' / '))
line('kinds', `${report.radius.kinds}  ${fmt(report.radius.values)}`)
line('outliers', report.radius.outliers.length === 0 ? 'none' : report.radius.outliers.map((row) => `${row.value} (${row.selector})`).join(' | '))
line('pills', report.radius.pills.join(' '))

console.log('\nshadow')
line('declarations', report.shadow.declarations)
line('tokens', fmt(report.shadow.tokens))
line('off-token', report.shadow.offToken.length === 0 ? 'none' : report.shadow.offToken.map((row) => `${row.selector} { ${row.value} }`).join(' | '))

console.log('\nopacity / z-index')
line('opacity kinds', `${report.opacity.kinds}  ${fmt(report.opacity.values)}`)
line('z-index kinds', `${report.zIndex.kinds}  ${fmt(report.zIndex.values)}`)

console.log('\ncolour')
line('hex literals', `${report.colour.hexTotal} (${report.colour.hexDistinct} distinct)`)
line('outside tokens', report.colour.outsideTokens)
line('families', Object.entries(report.colour.families).map(([name, n]) => `${name}:${n}`).join(' '))
line('var() uses', `${report.varUses} (${report.varNames} names declared)`)

console.log('\nnote: a value off the ladder is a question, not a failure. The gates in tests/')
console.log('      decide which questions are closed; this report shows what they cover.')

if (!selfCheck.ok) {
  console.error('\nself-check FAILED - these numbers should not be used:')
  for (const problem of selfCheck.problems) console.error(`  ${problem}`)
  process.exit(1)
}
