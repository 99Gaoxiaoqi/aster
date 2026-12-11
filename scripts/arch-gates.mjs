#!/usr/bin/env node
/**
 * Architecture gates: the rules that are cheap to check and expensive to relearn.
 *
 * Every gate prints one line and exits non-zero on violation. A gate that cannot be satisfied by a
 * reasonable change is worse than no gate: it gets deleted, and then nothing checks anything. So each
 * rule below is one that the codebase already satisfies, or that names its allowed exceptions explicitly.
 *
 * Run: node scripts/arch-gates.mjs [--json]
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, dirname, resolve, relative } from 'node:path'

const SRC = resolve(process.cwd(), 'src')

/**
 * Import cycles that exist today. The list must equal reality, not merely cover it: a new cycle fails the gate,
 * and so does a stale line (fixing a cycle means deleting its entry in the same commit). Otherwise the day
 * someone writes that cycle again, the gate calls it "known".
 */
const KNOWN_CYCLES = [
  ['agent/engines/cli.ts', 'agent/engines/pi.ts', 'agent/engines/direct.ts', 'agent/engine.ts']
  // `shared/ipc.ts <-> shared/skill-offer.ts` was here until 2026-12-12: SkillListRow moved to its authority
  // (`skill-offer.ts`) and the pair became one-way. Gone from the list so it can never be re-admitted as known.
]

const SLASH = String.fromCharCode(92)
const rel = (p) => relative(SRC, p).split(SLASH).join('/')

function sourceFiles(dir) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...sourceFiles(path))
    else if (/\.tsx?$/.test(entry.name)) out.push(path)
  }
  return out
}

// Any `from '...'` (one line, several lines, or `export ... from`), plus dynamic `import('...')`.
// A regex that needs the whole clause on one line misses 60 of 1,008 edges in this repo - and the edges it
// misses are exactly the ones a split file produces. A gate blind to the new case is a gate for the old tree.
const STATIC_IMPORT = /from\s*['"]([^'"]+)['"]/g
const DYNAMIC_IMPORT = /import\s*\(\s*['"]([^'"]+)['"]\s*\)/g
// A side-effect import has neither `from` nor parentheses: `import './pi'`. It is the cheapest way to write a
// cycle, and both earlier patterns were blind to it - the same blindness, one layer down.
const SIDE_EFFECT_IMPORT = /^[ \t]*import\s*['"]([^'"]+)['"]/gm

function importGraph(files) {
  const graph = new Map()
  for (const file of files) {
    const text = readFileSync(file, 'utf8')
    const deps = new Set()
    const specifiers = []
    for (const pattern of [STATIC_IMPORT, DYNAMIC_IMPORT, SIDE_EFFECT_IMPORT]) {
      pattern.lastIndex = 0
      let match
      while ((match = pattern.exec(text))) specifiers.push(match[1])
    }
    for (const spec of specifiers) {
      if (!spec.startsWith('.')) continue
      const base = resolve(dirname(file), spec)
      for (const candidate of [base + '.ts', base + '.tsx', join(base, 'index.ts'), join(base, 'index.tsx')]) {
        try {
          if (statSync(candidate).isFile()) {
            if (candidate !== file) deps.add(candidate)
            break
          }
        } catch {
          // not this suffix; try the next
        }
      }
    }
    graph.set(file, deps)
  }
  return graph
}

/** Tarjan, iterative: a 400-file graph is small, but recursion depth is not worth the gamble. */
function cycles(graph) {
  let counter = 0
  const index = new Map()
  const low = new Map()
  const onStack = new Set()
  const stack = []
  const found = []
  for (const root of graph.keys()) {
    if (index.has(root)) continue
    const work = [[root, 0]]
    while (work.length > 0) {
      const frame = work[work.length - 1]
      const [node, childIndex] = frame
      if (childIndex === 0) {
        index.set(node, counter)
        low.set(node, counter)
        counter += 1
        stack.push(node)
        onStack.add(node)
      }
      const children = [...(graph.get(node) ?? [])]
      if (childIndex < children.length) {
        frame[1] += 1
        const child = children[childIndex]
        if (!index.has(child)) work.push([child, 0])
        else if (onStack.has(child)) low.set(node, Math.min(low.get(node), index.get(child)))
        continue
      }
      if (low.get(node) === index.get(node)) {
        const component = []
        let member
        do {
          member = stack.pop()
          onStack.delete(member)
          component.push(member)
        } while (member !== node)
        if (component.length > 1) found.push(component.map(rel).sort())
      }
      work.pop()
      const parent = work[work.length - 1]
      if (parent !== undefined) low.set(parent[0], Math.min(low.get(parent[0]), low.get(node)))
    }
  }
  return found
}

const results = []
function gate(name, ok, detail) {
  results.push({ name, ok, detail })
}

const files = sourceFiles(SRC)
const graph = importGraph(files)
const edgeCount = [...graph.values()].reduce((sum, deps) => sum + deps.size, 0)
const found = cycles(graph).map((c) => c.join(','))
const allowed = KNOWN_CYCLES.map((c) => [...c].sort().join(','))
const fresh = found.filter((c) => !allowed.includes(c))
// An entry only describes this tree if the files it names are here. A test fixture with two files is not the
// repo, and its allowlist is empty by construction - so "gone" is only meaningful for entries we can see.
const present = (entry) => entry.split(',').every((file) => existsSync(join(SRC, file)))
const fixed = allowed.filter((c) => !found.includes(c) && present(c))
// The allowlist must equal reality, not merely cover it: an entry for a cycle that no longer exists is a hole,
// because the day someone writes that cycle again the gate says "known". Fixing a cycle therefore fails this
// gate until its line is deleted - one line, in the commit that fixed it.
gate(
  'no-new-import-cycles',
  fresh.length === 0 && fixed.length === 0,
  [
    fresh.length > 0 ? `new cycle(s): ${fresh.join(' | ')}` : null,
    fixed.length > 0 ? `known cycle(s) gone, delete the line(s): ${fixed.join(' | ')}` : null,
    `known=${allowed.length}, edges=${edgeCount}`
  ]
    .filter((part) => part !== null)
    .join('; ')
)

/**
 * No file crosses the ceiling without being named here, and a named file may only shrink.
 *
 * Big files are not a style complaint: they are the merge surface. Two agents in the same 3,000-line
 * file cannot work in parallel, and every review of a diff that large is a review of nothing. The list
 * below is today's debt, frozen at today's line count; extraction can only move it down.
 */
const FILE_CEILING = 1000
const GRANDFATHERED = new Map([
  ['main/index.ts', 5388],
  ['main/browser-manager.ts', 3722],
  ['agent/index.ts', 2977],
  ['renderer/src/messages.ts', 2014],
  ['renderer/src/agent-panel.tsx', 1756],
  ['renderer/src/chrome.tsx', 1623],
  ['main/extensions/shims.ts', 1037]
])
const overCeiling = []
const shrunk = []
for (const file of files) {
  const path = rel(file)
  const lines = readFileSync(file, 'utf8').split(String.fromCharCode(10)).length
  const frozen = GRANDFATHERED.get(path)
  if (frozen === undefined && lines > FILE_CEILING) overCeiling.push(`${path} ${lines}`)
  if (frozen !== undefined && lines > frozen) overCeiling.push(`${path} grew ${frozen}->${lines}`)
  if (frozen !== undefined && lines <= FILE_CEILING) shrunk.push(path)
}
gate(
  'no-file-above-ceiling',
  overCeiling.length === 0,
  overCeiling.length === 0
    ? `ceiling ${FILE_CEILING}; ${GRANDFATHERED.size} frozen files` + (shrunk.length > 0 ? ` (under ceiling now, drop from list: ${shrunk.join(', ')})` : '')
    : overCeiling.join(' | ')
)

/**
 * The composition root stays a composition root. `src/main/index.ts` is the assembly line: 139 imports
 * and 5,388 lines today. The gate holds the line at today's number so extraction can only move it down.
 */
const compositionRoot = join(SRC, 'main', 'index.ts')
const rootLines = readFileSync(compositionRoot, 'utf8').split('\n').length
const ROOT_CEILING = 5388
gate(
  'composition-root-does-not-grow',
  rootLines <= ROOT_CEILING,
  `src/main/index.ts ${rootLines} lines (ceiling ${ROOT_CEILING})`
)

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(results, null, 2))
} else {
  for (const { name, ok, detail } of results) console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`)
  const failed = results.filter((r) => !r.ok).length
  console.log(failed === 0 ? 'all architecture gates pass' : `${failed} gate(s) failed`)
}
process.exit(results.some((r) => !r.ok) ? 1 : 0)
