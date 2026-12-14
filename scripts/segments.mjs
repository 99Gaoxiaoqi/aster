// Measures a class-heavy source file so that "which part of it can move" is a reading, not an opinion.
//
// Written for `#105` (`browser-manager.ts`, 3,721 lines, 160 methods). The table it produced is in that
// card; this is the tool that must be re-runnable, because a table of counts whose reader cannot recompute
// them is a claim about the author rather than about the code.
//
//   node scripts/segments.mjs [file]            segments, one block each
//   node scripts/segments.mjs [file] --methods  one line per method
//   node scripts/segments.mjs [file] --json     the same numbers, for a test
//   node scripts/segments.mjs [file] --segments 1500-1999,2000-2499   measure your own split
//   node scripts/segments.mjs [file] --unit function  top-level functions + import runs
//   (with no --unit, a class file stays class mode and a class-less file uses function mode)
//
// Three readings, and why each one matters:
//
//   * **sibling calls, split into inside and crossing.** "How many siblings does this method call" is the
//     wrong question: a call to a method that moves with it costs nothing, and a call that crosses the cut
//     is the one that needs a port. The crossing number is what decides whether a split is cheap.
//   * **fan-in.** A method called from every corner of the file cannot be moved without giving everyone a
//     way to reach it. Those are the hubs to extract first, not last.
//   * **the cut profile.** For every boundary between consecutive methods, how many call edges would cross
//     it. A file with a seam has boundaries near zero; `browser-manager.ts` has none inside, which is the
//     single most useful thing the table says.
//
// The parser is `@babel/parser` (already a dependency of the test suite), and every line number comes from
// `loc`, not from counting braces: a method's end line is a fact about the tree, not about the text.
import fs from 'node:fs'
// The comment stripper is shared with the tests (tests/support/source-window.ts re-exports it), because a
// second copy of "what counts as a comment" is how the two readings drift apart.
import codeOnlyModule from './lib/code-only.cjs'
const { strippedLines } = codeOnlyModule

import path from 'node:path'
import { parse } from '@babel/parser'

const args = process.argv.slice(2)
const segmentsAt = args.indexOf('--segments')
// The value after `--segments` is a range, not the file: taking the first argument that does not start
// with `--` made `--segments 354-394` look for a file named "354-394".
// Only the token after an actual `--segments` is a range. With `segmentsAt === -1` this must not exclude
// index 0, which is where the file argument lives - that mistake made every `segments.mjs <file>` run
// silently measure the default file instead, including the one that should have failed on a missing path.
const docAt = args.indexOf('--doc')
// `--anchors` names a segment by its first and last method instead of by line numbers: `nameA..nameB`.
// The line numbers are then computed from the parse, so they follow the code when it moves. A range written
// as numbers is the one part of a generated document that nobody regenerates - and `#121` showed what that
// costs: after S1a moved two lines, the table still said `419-431` and still called it three methods.
const anchorsAt = args.indexOf('--anchors')
// `--unit function` measures the file's top-level functions instead of one class. `--unit class`
// keeps the original model even when the file also has top-level functions. With no flag, a file
// that has a class is measured as a class, and a class-less file is measured as functions: the
// original "declares no class" exit was the gap this mode exists to close.
const unitAt = args.indexOf('--unit')
const unitSpec = unitAt === -1 ? 'auto' : args[unitAt + 1]
if (unitSpec !== 'auto' && unitSpec !== 'class' && unitSpec !== 'function') {
  console.error('segments: --unit must be class, function or auto')
  process.exit(2)
}
const positional = args.filter((a, i) => !a.startsWith('--') && !(segmentsAt !== -1 && i === segmentsAt + 1) && !(docAt !== -1 && i === docAt + 1) && !(anchorsAt !== -1 && i === anchorsAt + 1) && !(unitAt !== -1 && i === unitAt + 1))
const file = positional[0] ?? 'src/main/browser-manager.ts'
const mode = args.includes('--doc') ? 'doc' : args.includes('--methods') ? 'methods' : args.includes('--json') ? 'json' : 'segments'
const custom = segmentsAt === -1 ? null : args[segmentsAt + 1]
const anchorSpec = anchorsAt === -1 ? null : args[anchorsAt + 1]

if (!fs.existsSync(file)) {
  // An empty result and a missing file must not look the same: everything below reports counts, and a count
  // of zero from a file that was never read is the most confidently wrong number this can print.
  console.error(`segments: ${file} does not exist`)
  process.exit(2)
}

const src = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n')
const ast = parse(src, { sourceType: 'module', plugins: ['typescript', 'jsx'] })
const isNode = (v) => v !== null && typeof v === 'object' && typeof v.type === 'string'

const imported = new Map()
for (const node of ast.program.body) {
  if (node.type !== 'ImportDeclaration') continue
  for (const spec of node.specifiers) imported.set(spec.local.name, node.source.value.replace(/^.*\//, ''))
}

const moduleFns = new Set()
let classNode = null
for (const node of ast.program.body) {
  const decl = node.type === 'ExportNamedDeclaration' && node.declaration ? node.declaration : node
  if (decl.type === 'ClassDeclaration' && decl.id) classNode = decl
  if (decl.type === 'FunctionDeclaration' && decl.id) moduleFns.add(decl.id.name)
  if (decl.type === 'VariableDeclaration') {
    for (const d of decl.declarations) {
      if (d.id.type === 'Identifier' && d.init && /Function|Arrow/.test(d.init.type)) moduleFns.add(d.id.name)
    }
  }
}
const functionUnits = []
const importRuns = []
const exportedNames = new Set()
let importRun = null
let importRunNumber = 0
const addFunctionUnit = (name, node, body, exported) => {
  functionUnits.push({
    name,
    kind: 'function',
    start: node.loc.start.line,
    end: node.loc.end.line,
    body,
    exported
  })
}
for (const node of ast.program.body) {
  if (node.type === 'ImportDeclaration') {
    if (importRun === null) {
      importRunNumber += 1
      importRun = {
        name: importRunNumber === 1 ? '(imports)' : `(imports ${importRunNumber})`,
        kind: 'imports',
        start: node.loc.start.line,
        end: node.loc.end.line
      }
      importRuns.push(importRun)
    }
    importRun.end = node.loc.end.line
    continue
  }
  importRun = null

  if (node.type === 'ExportNamedDeclaration' && node.specifiers) {
    for (const specifier of node.specifiers) {
      if (specifier.local && specifier.local.type === 'Identifier') exportedNames.add(specifier.local.name)
    }
  }
  const exported =
    node.type === 'ExportNamedDeclaration' || node.type === 'ExportDefaultDeclaration'
  const decl = exported && node.declaration ? node.declaration : node
  if (decl.type === 'FunctionDeclaration' && decl.id) {
    addFunctionUnit(decl.id.name, decl, decl.body, exported)
  }
  if (decl.type === 'VariableDeclaration') {
    for (const declarator of decl.declarations) {
      if (
        declarator.id.type === 'Identifier' &&
        declarator.init &&
        /Function|Arrow/.test(declarator.init.type)
      ) {
        addFunctionUnit(declarator.id.name, declarator, declarator.init, exported)
      }
    }
  }
}
for (const unit of functionUnits) {
  if (exportedNames.has(unit.name)) unit.exported = true
}
functionUnits.sort((a, b) => a.start - b.start || a.end - b.end)
const topLevelUnits = [...importRuns, ...functionUnits].sort((a, b) => a.start - b.start || a.end - b.end)

if (unitSpec === 'class' && !classNode) {
  console.error(`segments: ${file} declares no class`)
  process.exit(2)
}
const functionMode = unitSpec === 'function' || (unitSpec === 'auto' && !classNode && functionUnits.length > 0)
if (!classNode && !functionMode) {
  console.error(`segments: ${file} declares no class and no top-level functions`)
  process.exit(2)
}
if (functionMode) {
  process.exit(runFunctionMode())
}

const methods = []
for (const member of classNode.body.body) {
  let name = null
  let body = null
  if ((member.type === 'ClassMethod' || member.type === 'ClassPrivateMethod') && member.key.type === 'Identifier') {
    name = member.key.name
    body = member.body
  } else if (member.type === 'ClassProperty' && member.key.type === 'Identifier' && member.value) {
    // Only an arrow-function property is a method. Without this test the class's fields (`tabs`,
    // `permissions`, ...) are counted as one-line methods, and the tool measures declarations instead of
    // behaviour - which is exactly how the first version of this reported 225 methods for a class of 160.
    if (!/Function|Arrow/.test(member.value.type)) continue
    name = member.key.name
    body = member.value
  }
  if (name === null || body === null) continue

  const calls = new Set()
  const fields = new Set()
  const external = new Set()
  const walk = (node, parent) => {
    if (!isNode(node)) return
    if (node.type === 'MemberExpression' && !node.computed && node.object.type === 'ThisExpression' && node.property.type === 'Identifier') {
      if (parent && parent.type === 'CallExpression' && parent.callee === node) calls.add(node.property.name)
      else fields.add(node.property.name)
    }
    if (node.type === 'Identifier' && imported.has(node.name)) external.add(imported.get(node.name))
    for (const key of Object.keys(node)) {
      if (key === 'loc') continue
      const value = node[key]
      if (Array.isArray(value)) for (const item of value) walk(item, node)
      else if (isNode(value)) walk(value, node)
    }
  }
  walk(body, null)
  // Whether this method is reachable from outside the class. A `#name` or a `private` member is not: its
  // callers are all inside this file by construction, so it can never be the reason a split is expensive.
  const accessibility = member.accessibility ?? null
  const isPublic =
    member.type !== 'ClassPrivateMethod' && accessibility !== 'private' && accessibility !== 'protected'
  methods.push({
    name,
    public: isPublic,
    start: member.loc.start.line,
    end: member.loc.end.line,
    lines: member.loc.end.line - member.loc.start.line + 1,
    calls: [...calls],
    fields: [...fields],
    outer: [...new Set([...identifiersIn(body)])].filter((n) => moduleFns.has(n)),
    external: [...external]
  })
}

function* identifiersIn(node, parent = null) {
  if (!isNode(node)) return
  if (node.type === 'Identifier' && parent && parent.type === 'CallExpression' && parent.callee === node) yield node.name
  for (const key of Object.keys(node)) {
    if (key === 'loc') continue
    const value = node[key]
    if (Array.isArray(value)) for (const item of value) yield* identifiersIn(item, node)
    else if (isNode(value)) yield* identifiersIn(value, node)
  }
}

methods.sort((a, b) => a.start - b.start)
const names = new Set(methods.map((m) => m.name))
for (const m of methods) m.calls = m.calls.filter((c) => names.has(c))

const fanIn = new Map()
for (const m of methods) for (const c of m.calls) fanIn.set(c, (fanIn.get(c) ?? 0) + 1)

const cuts = []
for (let i = 0; i < methods.length - 1; i++) {
  let crossing = 0
  for (const m of methods) {
    for (const c of m.calls) {
      const a = methods.indexOf(m)
      const b = methods.findIndex((x) => x.name === c)
      if ((a <= i) !== (b <= i)) crossing++
    }
  }
  cuts.push({ after: methods[i].name, line: methods[i].end, left: i + 1, right: methods.length - i - 1, crossing })
}

// A segment is a line range. If the caller names none, the whole class is one, which is the honest default:
// this tool cannot invent a semantic boundary, and pretending to would be the same failure as guessing.
//
// `--anchors a..b,c..d` names each segment by its first and last method. A method that does not exist is an
// error, not an empty segment: silently measuring nothing is how a table keeps looking authoritative while
// covering the wrong lines.
const resolveAnchor = (name) => {
  const hits = methods.filter((m) => m.name === name)
  if (hits.length === 0) {
    console.error(`segments: no method named \`${name}\` in ${file} - the anchor does not resolve`)
    process.exit(2)
  }
  if (hits.length > 1) {
    console.error(`segments: \`${name}\` names ${hits.length} methods in ${file} - an anchor must be unambiguous`)
    process.exit(2)
  }
  return hits[0]
}

const ranges = anchorSpec
  ? anchorSpec.split(',').map((part) => {
      const [fromName, toName] = part.split('..')
      if (fromName === undefined || toName === undefined) {
        console.error(`segments: \`${part}\` is not a pair - write \`firstMethod..lastMethod\``)
        process.exit(2)
      }
      const from = resolveAnchor(fromName.trim())
      const to = resolveAnchor(toName.trim())
      if (to.start < from.start) {
        console.error(`segments: \`${part}\` ends before it starts (${to.start} < ${from.start})`)
        process.exit(2)
      }
      // The label is the resolved range, not the anchor text: a reader of the document wants the lines, and
      // a reader of the command wants the names. Both are shown, in the places each is useful.
      return { label: `${from.start}-${to.end}`, lo: from.start, hi: to.end, anchor: `${from.name}..${to.name}` }
    })
  : custom
    ? custom.split(',').map((part) => {
        const [lo, hi] = part.split('-').map(Number)
        return { label: `${lo}-${hi}`, lo, hi }
      })
    : [{ label: `${classNode.loc.start.line}-${classNode.loc.end.line}`, lo: classNode.loc.start.line, hi: classNode.loc.end.line }]

// How many call sites a method has **outside this file**. This is the second dimension of "can this move",
// and the one whose absence cost three rounds on `#121`: `setWebSession`, `setPrivateSession` and
// `setShortcutBinder` all cross zero internal boundaries, so the first version of this tool called them
// "moveable as it stands" - while files outside were calling them.
//
// The counting rule, because "0 callers" and "I did not look" must never be the same reading:
//   1. only `.name(` counts: that is a call on an instance. A bare `name(` is a module-level function that
//      happens to share the name, and in this file `setShortcutBinder` exists as both.
//   2. a type signature (`{ name(binding: ShortcutBinding): void }`) is not a call site, and the leading
//      dot is exactly what separates the two shapes.
//   3. the scope is every `.ts` under `src/`, minus the file being measured.
const srcRoot = path.resolve(path.dirname(file), '..', '..', 'src')
const listTs = (dir, out = []) => {
  if (!fs.existsSync(dir)) return out
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) listTs(full, out)
    else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full)
  }
  return out
}
const measuredPath = path.resolve(file)
const scannedFiles = listTs(srcRoot).filter((p) => path.resolve(p) !== measuredPath)
const textOf = new Map()
const callSitesOf = (name) => {
  const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const needle = new RegExp(`\\.${escaped}\\(`, 'g')
  let total = 0
  for (const p of scannedFiles) {
    let text = textOf.get(p)
    if (text === undefined) {
      // Stripped, or a `method(` inside a comment counts as a call site: one such comment moved a row
      // from 27 to 29 and made a segment look as if it needed a port it does not need.
      text = strippedLines(fs.readFileSync(p, 'utf8')).join(String.fromCharCode(10))
      textOf.set(p, text)
    }
    const hits = text.match(needle)
    if (hits !== null) total += hits.length
  }
  return total
}

// The other half of "can this move": call sites **in this same file but outside the segment**. The column
// above counts callers in other files, and on `#89` that column read 0 for a segment whose three callers were
// all in the same class - the verdict then said "moveable as it stands" while every caller would have to be
// re-pointed. Outbound and inbound are different questions: outbound is "what does this code need", inbound is
// "who needs this code", and moving is governed by the second one.
//
// Same counting rule as `callSitesOf` - `.name(` only, so a type signature is not a call - and the same
// reason for stating it: "0 callers" and "I did not look" must never read the same.
// Line numbers come from `strippedLines`, which keeps one entry per source line: dropping comment
// lines instead would shift every number below the removal.
const fileLines = strippedLines(fs.readFileSync(measuredPath, 'utf8'))
const inboundCallsOf = (name, lo, hi) => {
  const needle = '.' + name + '('
  let total = 0
  for (let index = 0; index < fileLines.length; index += 1) {
    const line = fileLines[index]
    if (line === undefined) continue
    const lineNumber = index + 1
    if (lineNumber >= lo && lineNumber <= hi) continue
    let at = line.indexOf(needle)
    while (at !== -1) {
      total += 1
      at = line.indexOf(needle, at + needle.length)
    }
  }
  return total
}

const measure = ({ label, lo, hi, anchor }) => {
  const mine = methods.filter((m) => m.start >= lo && m.start <= hi)
  const own = new Set(mine.map((m) => m.name))
  let inside = 0
  let crossing = 0
  for (const m of mine) for (const c of m.calls) (own.has(c) ? inside++ : crossing++)
  // Public callers are summed over the segment's public methods: a private method has none by construction,
  // so counting them would only add zeros and hide which method actually holds the callers.
  const publicCallers = mine.filter((m) => m.public).reduce((sum, m) => sum + callSitesOf(m.name), 0)
  const inboundCallers = mine.reduce((sum, m) => sum + inboundCallsOf(m.name, lo, hi), 0)
  return {
    label,
    anchor,
    methods: mine.length,
    lines: mine.reduce((sum, m) => sum + m.lines, 0),
    stateFields: new Set(mine.flatMap((m) => m.fields)).size,
    siblingCallsInside: inside,
    siblingCallsCrossing: crossing,
    publicCallers,
    inboundCallers,
    // Carried in the JSON as well as the table: anything that branches on the verdict reads the same one the
    // document shows, instead of keeping a second copy of the rule.
    verdict: verdictOf(crossing, publicCallers, inboundCallers),
    moduleFunctions: new Set(mine.flatMap((m) => m.outer)).size,
    external: [...new Set(mine.flatMap((m) => m.external))].sort()
  }
}

const report = {
  file,
  classStart: classNode.loc.start.line,
  classEnd: classNode.loc.end.line,
  methods: methods.length,
  moduleFunctions: moduleFns.size,
  segments: ranges.map(measure),
  // The boundary with the fewest crossing edges, among those that leave at least three methods on the
  // left: a cut that isolates one method is a fact about that method, not a seam in the file.
  cheapestCut: cuts.filter((c) => c.left >= 3).sort((a, b) => a.crossing - b.crossing)[0] ?? null,
  medianCrossing: cuts.length === 0 ? 0 : cuts.map((c) => c.crossing).sort((a, b) => a - b)[Math.floor(cuts.length / 2)]
}

if (mode === 'json') {
  console.log(JSON.stringify(report))
} else if (mode === 'methods') {
  for (const m of methods) {
    console.log(
      [String(m.start).padStart(5), String(m.end).padStart(5), String(m.lines).padStart(5), m.name.padEnd(30), String(fanIn.get(m.name) ?? 0).padStart(3), String(m.calls.length).padStart(3), String(m.fields.length).padStart(3), (m.public ? 'pub' : 'int') + ' ' + String(callSitesOf(m.name)).padStart(2), m.calls.join(',')].join(' | ')
    )
  }
  console.log(`methods=${report.methods} class=${report.classStart}-${report.classEnd} moduleFunctions=${report.moduleFunctions}`)
} else {
  console.log(`${path.basename(file)}: class ${report.classStart}-${report.classEnd}, ${report.methods} methods, ${report.moduleFunctions} module-level functions`)
  for (const s of report.segments) {
    console.log('')
    console.log(`  ${s.label}: ${s.methods} methods, ${s.lines} lines, ${s.stateFields} state fields`)
    console.log(`    sibling calls  inside ${s.siblingCallsInside} / crossing ${s.siblingCallsCrossing}`)
    console.log(`    same-file module functions used: ${s.moduleFunctions}`)
    console.log(`    external: ${s.external.length === 0 ? '(none)' : s.external.join(' ')}`)
    console.log(`    call sites outside this file: ${s.publicCallers}`)
    console.log(`    call sites in this file, outside the segment: ${s.inboundCallers}`)
    console.log(`    -> ${verdictOf(s.siblingCallsCrossing, s.publicCallers, s.inboundCallers)}`)
  }
  if (report.cheapestCut) {
    console.log('')
    console.log(`  cheapest internal cut: after \`${report.cheapestCut.after}\` (line ${report.cheapestCut.line}), ${report.cheapestCut.crossing} crossing calls, ${report.cheapestCut.left} methods left / ${report.cheapestCut.right} right`)
    console.log(`  median boundary in this file: ${report.medianCrossing} crossing calls`)
  }
}

// `--doc <path>` renders the table as markdown, so that docs/browser-manager-segments.md is generated
// rather than written. A hand-written table of measurements goes stale in silence - and a stale document
// is worse than none, because the next reader believes a structure that no longer holds.
// `tests/browser-manager-segments.test.ts` regenerates it and fails when the two differ.
//
// The document contains only what can be measured. Judgements that need the implementation read ("this
// constructor is really assembly, not a slice") stay in the card: putting them here would make half the
// file regenerable and the other half quietly wrong.
// The verdict takes the worse of three dimensions, it does not multiply them. Multiplying looks like "both
// matter", but a segment with zero crossing calls multiplies to zero whatever its callers are - and that is
// exactly the reading that called `setShortcutBinder` moveable while files outside were calling it.
//
//   crossing: at most 2 is a move, 3-6 needs a port designed first, more needs the shape written down
//   callers outside the file: any one has to be re-pointed, so it needs a port
//   callers in this file: the same threshold as crossing. A handful is an edit; more means the segment is
//     load-bearing and the "what is this now" question has to be answered before it moves. Counting this
//     dimension is the correction from `#89`: the parents of `reviveSuspended` and `applyWakeBudget` were all
//     in the same class, so both of the other columns read 0 and the verdict said "moveable as it stands".
// A function declaration, not a `const`: the text mode above calls it before this point in the file, and a
// `const` would be in its temporal dead zone there.
function verdictOf(crossing, callers, inbound) {
  const byCrossing = crossing <= 2 ? 0 : crossing <= 6 ? 1 : 2
  const byCallers = callers === 0 ? 0 : 1
  const byInbound = inbound <= 2 ? 0 : inbound <= 6 ? 1 : 2
  const level = Math.max(byCrossing, byCallers, byInbound)
  return level === 0 ? 'moveable as it stands' : level === 1 ? 'needs a port designed first' : 'write the shape down first'
}
if (mode === 'doc') {
  const docPath = args[args.indexOf('--doc') + 1]
  const lines = []
  lines.push(`# ${path.basename(file)}: which parts can move`)
  lines.push('')
  // A document generated from "the whole class as one segment" is not the document the tests compare
  // against, and the reader who copies the command from line 3 would get it. Refusing is cheaper than a
  // wrong document that looks right: the anchors live in the test, and the message says where.
  if (anchorSpec === null && custom === null) {
    console.error(
      'segments: refusing to generate the document from one whole-class segment - pass --anchors (the twelve\n' +
        'pairs are in tests/browser-manager-segments.test.ts, constant ANCHORS) or --segments with explicit ranges'
    )
    process.exit(2)
  }
  const command = anchorSpec
    ? `node scripts/segments.mjs ${file} --anchors ${report.segments.map((s) => s.anchor ?? s.label).join(',')} --doc ${docPath}`
    : `node scripts/segments.mjs ${file} --segments ${report.segments.map((s) => s.label).join(',')} --doc ${docPath}`
  lines.push(`Generated by \`${command}\`.`)
  lines.push('Do not edit this file: `tests/browser-manager-segments.test.ts` regenerates it and fails')
  lines.push('when the two differ. To change a line, change the code and regenerate.')
  lines.push('')
  lines.push('## What the numbers mean')
  lines.push('')
  lines.push('| column | how to read it |')
  lines.push('| --- | --- |')
  lines.push('| sibling calls, inside | calls to methods that move with the segment: free, they travel together |')
  lines.push('| sibling calls, crossing | calls that would leave the segment: **these are what needs a port** |')
  lines.push('| state fields | distinct `this.x` fields the segment reads or writes |')
  lines.push('| call sites outside | `.name(` occurrences of the segment\'s public methods under `src/`, minus this file. A bare `name(` is a module-level function with the same name and is not counted; a type signature is not a call |')
  lines.push('| call sites in this file, outside the segment | `.name(` occurrences of the segment methods in this same file but outside its line range. The first column counts who is *outside*; this one counts who is *above and below* - the callers that a move has to re-point |')
  lines.push('| verdict | the worse of three dimensions: crossing at most 2, no outside caller and at most 2 same-file callers is a move; 3-6 on either call count, or any outside caller, needs a port designed first; more needs the shape written down |')
  lines.push('')
  lines.push(`The class runs from line ${report.classStart} to ${report.classEnd} and holds ${report.methods} methods,`)
  lines.push(`calling ${report.moduleFunctions} module-level functions of the same file.`)
  lines.push('')
  lines.push('## Segments')
  lines.push('')
  lines.push('| segment | lines | methods | sibling calls (inside / crossing) | state fields | call sites outside | call sites in this file | external | verdict |')
  lines.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- |')
  for (const s of report.segments) {
    const external = s.external.length === 0 ? '(none)' : s.external.join(' ')
    lines.push(`| ${s.label} | ${s.lines} | ${s.methods} | ${s.siblingCallsInside} / **${s.siblingCallsCrossing}** | ${s.stateFields} | **${s.publicCallers}** | **${s.inboundCallers}** | ${external} | ${verdictOf(s.siblingCallsCrossing, s.publicCallers, s.inboundCallers)} |`)
  }
  lines.push('')
  lines.push('## The seams')
  lines.push('')
  if (report.cheapestCut === null) {
    lines.push('No internal boundary was measured: the file has fewer than four methods.')
  } else {
    lines.push(`The cheapest internal cut that leaves at least three methods on its left sits after \`${report.cheapestCut.after}\` (line ${report.cheapestCut.line}): **${report.cheapestCut.crossing}** calls would cross it, with ${report.cheapestCut.left} methods on one side and ${report.cheapestCut.right} on the other.`)
    lines.push('')
    lines.push(`The median boundary in this file crosses **${report.medianCrossing}** calls. A file with a seam has boundaries near zero in the middle as well as at the ends; a low number only at the very start is a preamble, not a seam.`)
  }
  lines.push('')
  lines.push('## How to recompute')
  lines.push('')
  lines.push('```')
  lines.push(`node scripts/segments.mjs ${file}`)
  lines.push(`node scripts/segments.mjs ${file} --anchors ${report.segments.map((s) => s.anchor ?? s.label).join(',')}`)
  lines.push('```')
  lines.push('')
  lines.push('The anchors name methods, not lines: `--anchors` resolves each pair to the lines it occupies now, so a')
  lines.push('segment follows the code when it moves. The ranges in the table above are that resolution.')
  lines.push('')
  const text = lines.join('\n')
  if (args.includes('--check')) {
    const existing = fs.existsSync(docPath) ? fs.readFileSync(docPath, 'utf8').replace(/\r\n/g, '\n') : null
    if (existing !== text) {
      console.error(`segments: ${docPath} is out of date - run the command above and commit the result`)
      process.exitCode = 1
    } else {
      console.log(`segments: ${docPath} is up to date`)
    }
  } else {
    fs.writeFileSync(docPath, text, 'utf8')
    console.log(`segments: wrote ${docPath} (${report.segments.length} segments)`)
  }
}

﻿function runFunctionMode() {
  if (functionUnits.length === 0) {
    console.error(`segments: ${file} declares no top-level functions`)
    return 2
  }

  const splitLines = src.split('\n')
  const totalLines = src.endsWith('\n') ? splitLines.length - 1 : splitLines.length
  const lineStarts = [0]
  for (let index = 0; index < src.length; index += 1) {
    if (src[index] === '\n') lineStarts.push(index + 1)
  }

  let logicAt = null
  try {
    const gatePath = path.join(path.dirname(path.resolve(process.argv[1])), 'arch-gates.mjs')
    const gateText = fs.readFileSync(gatePath, 'utf8')
    const start = gateText.indexOf('function logicLines(text)')
    if (start >= 0) {
      let depth = 0
      let end = -1
      for (let index = gateText.indexOf('{', start); index < gateText.length; index += 1) {
        if (gateText[index] === '{') depth += 1
        else if (gateText[index] === '}') {
          depth -= 1
          if (depth === 0) {
            end = index + 1
            break
          }
        }
      }
      if (end > start) {
        logicAt = new Function(
          `return (${gateText.slice(start, end).replace('function logicLines', 'function')})`
        )()
      }
    }
  } catch {
    logicAt = null
  }
  const logicTotal = logicAt === null ? null : logicAt(src)
  const logicInRange = (lo, hi) => {
    if (logicAt === null) return null
    const from = lineStarts[lo - 1] ?? src.length
    const to = lineStarts[hi] ?? src.length
    return logicAt(src.slice(0, to)) - logicAt(src.slice(0, from))
  }

  const functionNames = new Map(functionUnits.map((unit) => [unit.name, unit]))
  for (const unit of functionUnits) {
    const counts = new Map()
    const external = new Set()
    const walk = (node) => {
      if (!isNode(node)) return
      if (
        (node.type === 'CallExpression' || node.type === 'OptionalCallExpression') &&
        node.callee.type === 'Identifier'
      ) {
        counts.set(node.callee.name, (counts.get(node.callee.name) ?? 0) + 1)
      }
      if (node.type === 'Identifier' && imported.has(node.name)) external.add(imported.get(node.name))
      for (const key of Object.keys(node)) {
        if (key === 'loc') continue
        const value = node[key]
        if (Array.isArray(value)) for (const item of value) walk(item, node)
        else if (isNode(value)) walk(value, node)
      }
    }
    walk(unit.body)
    unit.callCounts = new Map(
      [...counts].filter(([name]) => functionNames.has(name) && functionNames.get(name) !== unit)
    )
    unit.calls = [...unit.callCounts.keys()].sort()
    unit.external = [...external].sort()
  }

  const fanIn = new Map()
  let callEdges = 0
  for (const unit of functionUnits) {
    for (const [name, count] of unit.callCounts) {
      fanIn.set(name, (fanIn.get(name) ?? 0) + count)
      callEdges += count
    }
  }

  const repoRoot = path.resolve(path.dirname(path.resolve(process.argv[1])), '..')
  const measuredPath = path.resolve(file)
  const srcRoot = path.resolve(path.dirname(file), '..', '..', 'src')
  const listTs = (dir, out = []) => {
    if (!fs.existsSync(dir)) return out
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) listTs(full, out)
      else if (entry.isFile() && entry.name.endsWith('.ts')) out.push(full)
    }
    return out
  }
  const scannedFiles = listTs(srcRoot).filter((p) => path.resolve(p) !== measuredPath)
  const textOf = new Map()
  const callSitesOf = (name) => {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const needle = new RegExp(`\\b${escaped}\\s*\\(`, 'g')
    let total = 0
    for (const p of scannedFiles) {
      let text = textOf.get(p)
      if (text === undefined) {
        text = strippedLines(fs.readFileSync(p, 'utf8')).join(String.fromCharCode(10))
        textOf.set(p, text)
      }
      const hits = text.match(needle)
      if (hits !== null) total += hits.length
    }
    return total
  }

  const resolveAnchor = (name) => {
    const hits = functionUnits.filter((unit) => unit.name === name)
    if (hits.length === 0) {
      console.error(`segments: no top-level function named \`${name}\` in ${file} - the anchor does not resolve`)
      process.exit(2)
    }
    if (hits.length > 1) {
      console.error(`segments: \`${name}\` names ${hits.length} top-level functions in ${file} - an anchor must be unambiguous`)
      process.exit(2)
    }
    return hits[0]
  }

  const ranges = anchorSpec
    ? anchorSpec.split(',').map((part) => {
        const [fromName, toName] = part.split('..')
        if (fromName === undefined || toName === undefined) {
          console.error(`segments: \`${part}\` is not a pair - write \`firstFunction..lastFunction\``)
          process.exit(2)
        }
        const from = resolveAnchor(fromName.trim())
        const to = resolveAnchor(toName.trim())
        if (to.start < from.start) {
          console.error(`segments: \`${part}\` ends before it starts (${to.start} < ${from.start})`)
          process.exit(2)
        }
        return {
          label: `${from.start}-${to.end}`,
          lo: from.start,
          hi: to.end,
          anchor: `${from.name}..${to.name}`,
          kind: 'function'
        }
      })
    : custom
      ? custom.split(',').map((part) => {
          const [lo, hi] = part.split('-').map(Number)
          return { label: `${lo}-${hi}`, lo, hi, kind: 'custom' }
        })
      : topLevelUnits.map((unit) => ({
          label: `${unit.start}-${unit.end}`,
          lo: unit.start,
          hi: unit.end,
          anchor: unit.kind === 'function' ? unit.name : null,
          kind: unit.kind
        }))

  for (const range of ranges) {
    if (!Number.isInteger(range.lo) || !Number.isInteger(range.hi) || range.lo < 1 || range.hi < range.lo) {
      console.error(`segments: invalid range ${range.label}`)
      process.exit(2)
    }
    if (range.hi > totalLines) {
      console.error(`segments: ${range.label} ends after ${file}'s last line (${totalLines})`)
      process.exit(2)
    }
  }

  const covered = new Array(totalLines + 1).fill(0)
  for (const range of ranges) {
    for (let line = range.lo; line <= range.hi; line += 1) covered[line] += 1
  }
  const segmentLineSum = ranges.reduce((sum, range) => sum + (range.hi - range.lo + 1), 0)
  const gapLines = covered.filter((count, line) => line > 0 && count === 0).length
  const overlapLines = covered.reduce((sum, count) => sum + Math.max(0, count - 1), 0)
  const coverageOk = segmentLineSum - overlapLines + gapLines === totalLines

  const measure = (range) => {
    const mine = functionUnits.filter((unit) => unit.start >= range.lo && unit.start <= range.hi)
    const own = new Set(mine.map((unit) => unit.name))
    let inside = 0
    let crossing = 0
    for (const unit of mine) {
      for (const [name, count] of unit.callCounts) {
        if (own.has(name)) inside += count
        else crossing += count
      }
    }
    const publicCallers = mine
      .filter((unit) => unit.exported)
      .reduce((sum, unit) => sum + callSitesOf(unit.name), 0)
    let inboundCallers = 0
    for (const unit of mine) {
      for (const other of functionUnits) {
        if (other.start >= range.lo && other.start <= range.hi) continue
        inboundCallers += other.callCounts.get(unit.name) ?? 0
      }
    }
    const external = [...new Set(mine.flatMap((unit) => unit.external))].sort()
    const verdict =
      range.kind === 'imports'
        ? 'imports only: the file preamble'
        : verdictOf(crossing, publicCallers, inboundCallers)
    return {
      label: range.label,
      anchor: range.anchor ?? null,
      kind: range.kind,
      functions: mine.length,
      raw: range.hi - range.lo + 1,
      logic: logicInRange(range.lo, range.hi),
      lines: mine.reduce((sum, unit) => sum + (unit.end - unit.start + 1), 0),
      callsInside: inside,
      callsCrossing: crossing,
      siblingCallsInside: inside,
      siblingCallsCrossing: crossing,
      publicCallers,
      inboundCallers,
      external,
      verdict
    }
  }

  const topIndex = new Map(topLevelUnits.map((unit, index) => [unit, index]))
  const cuts = []
  for (let index = 0; index < topLevelUnits.length - 1; index += 1) {
    let crossing = 0
    for (const unit of functionUnits) {
      const from = topIndex.get(unit)
      for (const [name, count] of unit.callCounts) {
        const to = topIndex.get(functionNames.get(name))
        if (from === undefined || to === undefined) continue
        if ((from <= index) !== (to <= index)) crossing += count
      }
    }
    cuts.push({
      after: topLevelUnits[index].name,
      line: topLevelUnits[index].end,
      left: index + 1,
      right: topLevelUnits.length - index - 1,
      crossing
    })
  }

  const measuredSegments = ranges.map(measure)
  const segmentLogicSum = measuredSegments.reduce((sum, segment) => sum + (segment.logic ?? 0), 0)
  const uncoveredRanges = []
  let uncoveredStart = null
  for (let line = 1; line <= totalLines; line += 1) {
    if (covered[line] === 0) {
      if (uncoveredStart === null) uncoveredStart = line
    } else if (uncoveredStart !== null) {
      uncoveredRanges.push({ lo: uncoveredStart, hi: line - 1 })
      uncoveredStart = null
    }
  }
  if (uncoveredStart !== null) uncoveredRanges.push({ lo: uncoveredStart, hi: totalLines })
  const gapLogic =
    logicAt === null
      ? null
      : uncoveredRanges.reduce((sum, range) => sum + (logicInRange(range.lo, range.hi) ?? 0), 0)
  const logicCoverageOk =
    logicAt === null || overlapLines > 0 ? null : segmentLogicSum + gapLogic === logicTotal

  const report = {
    file,
    unit: 'function',
    totalLines,
    splitLines: splitLines.length,
    logicLines: logicTotal,
    topLevelFunctions: functionUnits.length,
    importSegments: importRuns.length,
    callEdges,
    segmentLineSum,
    gapLines,
    overlapLines,
    coverageOk,
    segmentLogicSum,
    gapLogic,
    logicCoverageOk,
    segments: measuredSegments,
    cheapestCut: cuts.filter((cut) => cut.left >= 3).sort((a, b) => a.crossing - b.crossing)[0] ?? null,
    medianCrossing:
      cuts.length === 0 ? 0 : cuts.map((cut) => cut.crossing).sort((a, b) => a - b)[Math.floor(cuts.length / 2)]
  }

  if (mode === 'json') {
    console.log(JSON.stringify(report))
    return 0
  }

  if (mode === 'methods') {
    for (const unit of functionUnits) {
      const outside = unit.exported ? callSitesOf(unit.name) : 0
      console.log(
        [
          String(unit.start).padStart(5),
          String(unit.end).padStart(5),
          String(unit.end - unit.start + 1).padStart(5),
          unit.name.padEnd(34),
          String(fanIn.get(unit.name) ?? 0).padStart(3),
          String(unit.calls.length).padStart(3),
          String(unit.external.length).padStart(3),
          (unit.exported ? 'exp' : 'int') + ' ' + String(outside).padStart(2),
          unit.calls.join(',')
        ].join(' | ')
      )
    }
    console.log(`topLevelFunctions=${report.topLevelFunctions} imports=${report.importSegments} lines=${report.totalLines}`)
    return 0
  }

  const tableRows = report.segments.map((segment) => {
    const name = segment.anchor === null ? segment.label : `${segment.label} ${segment.anchor}`
    return {
      name,
      raw: segment.raw,
      logic: segment.logic === null ? 'n/a' : segment.logic,
      functions: segment.functions,
      calls: `${segment.callsInside}/${segment.callsCrossing}`,
      outside: segment.publicCallers,
      same: segment.inboundCallers,
      verdict: segment.verdict,
      external: segment.external
    }
  })
  const widths = {
    name: Math.max(7, ...tableRows.map((row) => row.name.length)),
    raw: 4,
    logic: 5,
    functions: 9,
    calls: 13,
    outside: 7,
    same: 9,
    verdict: 6
  }
  console.log(
    `${path.basename(file)}: function mode, ${report.topLevelFunctions} top-level functions, ${report.importSegments} import segment(s)`
  )
  console.log(
    `  ${report.totalLines} lines (wc -l) · ` +
      `${report.logicLines === null ? 'logic n/a' : `logic ${report.logicLines} (segments ${report.segmentLogicSum} + gaps ${report.gapLogic})`}` +
      `${report.logicCoverageOk === false ? ' (MISMATCH)' : ''} · ` +
      `segments ${report.segmentLineSum} + gaps ${report.gapLines}` +
      `${report.overlapLines > 0 ? ` - overlaps ${report.overlapLines}` : ''} = ${report.totalLines}` +
      `${report.coverageOk ? '' : ' (MISMATCH)'}`
  )
  console.log('')
  console.log(
    `  ${'segment'.padEnd(widths.name)}  ${'raw'.padStart(widths.raw)}  ${'logic'.padStart(widths.logic)}  ` +
      `${'functions'.padStart(widths.functions)}  ${'calls in/cross'.padEnd(widths.calls)}  ` +
      `${'outside'.padStart(widths.outside)}  ${'same-file'.padStart(widths.same)}  verdict`
  )
  for (const row of tableRows) {
    console.log(
      `  ${row.name.padEnd(widths.name)}  ${String(row.raw).padStart(widths.raw)}  ${String(row.logic).padStart(widths.logic)}  ` +
        `${String(row.functions).padStart(widths.functions)}  ${row.calls.padEnd(widths.calls)}  ` +
        `${String(row.outside).padStart(widths.outside)}  ${String(row.same).padStart(widths.same)}  ${row.verdict}`
    )
    if (row.external.length > 0) console.log(`    external: ${row.external.join(' ')}`)
  }
  if (report.cheapestCut) {
    console.log('')
    console.log(
      `  cheapest internal cut: after \`${report.cheapestCut.after}\` (line ${report.cheapestCut.line}), ` +
        `${report.cheapestCut.crossing} crossing calls, ${report.cheapestCut.left} units left / ${report.cheapestCut.right} right`
    )
    console.log(`  median boundary in this file: ${report.medianCrossing} crossing calls`)
  }
  if (mode === 'doc') {
    const docPath = args[args.indexOf('--doc') + 1]
    const lines = []
    lines.push(`# ${path.basename(file)}: top-level functions and imports`)
    lines.push('')
    const command = anchorSpec
      ? `node scripts/segments.mjs ${file} --unit function --anchors ${report.segments.map((s) => s.anchor).join(',')} --doc ${docPath}`
      : custom
        ? `node scripts/segments.mjs ${file} --unit function --segments ${report.segments.map((s) => s.label).join(',')} --doc ${docPath}`
        : `node scripts/segments.mjs ${file} --unit function --doc ${docPath}`
    lines.push(`Generated by \`${command}\`.`)
    lines.push('Do not edit this file: regenerate it from the command above.')
    lines.push('')
    lines.push('## Table')
    lines.push('')
    lines.push('| segment | raw lines | logic lines | top-level functions | calls (inside / crossing) | call sites outside | call sites in this file | verdict |')
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |')
    for (const segment of report.segments) {
      lines.push(
        `| ${segment.label}${segment.anchor ? ` (${segment.anchor})` : ''} | ${segment.raw} | ` +
          `${segment.logic === null ? 'n/a' : segment.logic} | ${segment.functions} | ` +
          `${segment.callsInside} / ${segment.callsCrossing} | ${segment.publicCallers} | ` +
          `${segment.inboundCallers} | ${segment.verdict} |`
      )
    }
    lines.push('')
    lines.push('## External imports')
    lines.push('')
    for (const segment of report.segments) {
      if (segment.external.length > 0) lines.push(`- ${segment.label}: ${segment.external.join(' ')}`)
    }
    lines.push('')
    lines.push(`Logic coverage: ${report.segmentLogicSum} segment logic + ${report.gapLogic} gap logic = ${report.logicLines} (arch-gates logicLines).`)
    lines.push(`Coverage: ${report.segmentLineSum} segment lines + ${report.gapLines} gap lines` +
      `${report.overlapLines > 0 ? ` - ${report.overlapLines} overlap lines` : ''} = ${report.totalLines} (wc -l).`)
    const text = lines.join('\n')
    if (args.includes('--check')) {
      const existing = fs.existsSync(docPath) ? fs.readFileSync(docPath, 'utf8').replace(/\r\n/g, '\n') : null
      if (existing !== text) {
        console.error(`segments: ${docPath} is out of date - run the command above and commit the result`)
        return 1
      }
      console.log(`segments: ${docPath} is up to date`)
      return 0
    }
    fs.writeFileSync(docPath, text, 'utf8')
    console.log(`segments: wrote ${docPath} (${report.segments.length} segments)`)
  }
  return 0
}
