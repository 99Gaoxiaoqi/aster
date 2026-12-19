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
  // Empty on purpose: both cycles were removed by their own batch (the four engines through a contract
  // file, and shared/ipc.ts <-> skill-offer.ts by moving the row type to its authority). An entry here
  // means a cycle we agreed to live with; there is none, so adding one has to be a deliberate edit.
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
 * Lines that carry logic: comments and blank lines are not charged for.
 *
 * A gate that counts comments as entropy charges for the note that keeps the next change from
 * relearning the trap. `199af75` wrote thirteen lines explaining one click path and this gate went red
 * for them, which means the rule was measuring the wrong thing: the cost of a big file is the code two
 * agents cannot merge in parallel, not the explanation of why that code is shaped that way.
 *
 * Measured line-based on purpose. A real lexer would need the TypeScript parser, and this repo's
 * `typescript` is 7.0.2, the native build: its JS entry exports `version` and nothing else, so
 * `ts.createSourceFile` does not exist here. What this does understand:
 *   - a backslash escapes the next character, which is what keeps `/a\/\/b/` from reading as a comment
 *   - a single or double quote ends at the end of the line, since a TS string cannot span lines
 *   - a backtick carries to the next line, so `//` inside a template is text
 *   - a block comment carries across lines, and a line holds logic if any character sits outside one
 * Two shapes this does not track: a template with a template inside it (the inner pair closes and
 * reopens the outer one) flips the template state at each backtick, so the lines between them are
 * guessed rather than known; and a regex literal with an unescaped block-comment or line-comment opener inside
 * (`/[/*]/`) reads as a comment start and drops the rest of that line. When that swallows the closing
 * of a block, the scan ends unbalanced and the function returns the raw line count instead: a file that
 * typechecks cannot legitimately end inside a comment or a template, so the failure mode is an overcount
 * that shows up as a red, never an undercount that passes quietly. The same function counts both sides of
 * every comparison, so the freeze cannot drift; only files already at 1,000+ raw lines are measured.
 */
function logicLines(text) {
  let inBlock = false
  let inTemplate = false
  let count = 0
  for (const line of text.split(String.fromCharCode(10))) {
    let i = 0
    let hasCode = false
    while (i < line.length) {
      const ch = line[i]
      if (inBlock) {
        if (ch === '*' && line[i + 1] === '/') {
          inBlock = false
          i += 2
          continue
        }
        i += 1
        continue
      }
      if (inTemplate) {
        if (ch === '\\') {
          i += 2
          continue
        }
        if (ch === '`') {
          inTemplate = false
          i += 1
          continue
        }
        // A blank line inside a template is blank in LF and \r in CRLF; counting the CRLF one made the
        // same file measure 2 lines larger on a Windows checkout than on git show, and a freeze value
        // that moves with the line endings is not a freeze.
        if (ch !== String.fromCharCode(13)) hasCode = true
        i += 1
        continue
      }
      if (ch === '/' && line[i + 1] === '/') break
      if (ch === '/' && line[i + 1] === '*') {
        inBlock = true
        i += 2
        continue
      }
      if (ch === '\\') {
        hasCode = true
        i += 2
        continue
      }
      if (ch === '`') {
        inTemplate = true
        hasCode = true
        i += 1
        continue
      }
      if (ch === '"' || ch === String.fromCharCode(39)) {
        hasCode = true
        i += 1
        while (i < line.length) {
          if (line[i] === '\\') {
            i += 2
            continue
          }
          if (line[i] === ch) {
            i += 1
            break
          }
          i += 1
        }
        continue
      }
      if (ch !== ' ' && ch !== '\t' && ch !== '\r') hasCode = true
      i += 1
    }
    if (hasCode) count += 1
  }
  // An unterminated block comment or template means the scan lost its place, which a file that typechecks
  // cannot do: the cost is a regex literal opening a comment it never closes. Fall back to raw lines,
  // because overcounting a file shows up as a red while undercounting it in silence is how a gate stops
  // guarding. A regex-position heuristic was tried first and dropped: `foo(/* why */)` and `x( // note`
  // made it count comments as code, which read as a false 10% growth on five frozen files.
  if (inBlock || inTemplate) return text.split(String.fromCharCode(10)).length
  return count
}

/**
 * No file crosses the ceiling without being named here, and a named file may only shrink - in the
 * same commit that lowers its entry. Any disagreement between the table and the tree is red: a file
 * that has quietly dropped below its frozen number is how the table turns into history (19 lines did
 * exactly that between #154 and #155).
 *
 * Big files are not a style complaint: they are the merge surface. Two agents in the same 3,000-line
 * file cannot work in parallel, and every review of a diff that large is a review of nothing. The list
 * below is today's debt, frozen at today's logic-line count; extraction can only move it down, while
 * the explanation around it is free. Both numbers are reported so a reader can tell which one moved.
 *
 * `main/extensions/shims.ts` came off the list in the same batch that changed the measurement. That
 * reading belongs to a specific tree, not to today: 1,037 raw / 900 logic while the six cuts were being
 * landed (`docs/shims-segments.md` carries the per-cut numbers with their shas). Later work added API
 * surface back, so re-measure before quoting a number for this file - a frozen reading quoted as a
 * current one is the same lie as a list that keeps a name it no longer needs.
 */
const FILE_CEILING = 1000
function frozenMismatch(path, frozen, logic, total, label) {
  const delta = logic - frozen
  const direction = delta > 0 ? 'grew' : 'shrank'
  const amount = delta > 0 ? `+${delta}` : `-${-delta}`
  const relation = delta > 0 ? 'over' : 'under'
  const fix = delta < 0 ? `; lower ${label} in the same commit` : ''
  return `${path} ${direction} ${frozen}->${logic} logic lines (${total} total), ${amount} ${relation} ${label}${fix}`
}
const GRANDFATHERED = new Map([
  ['main/index.ts', 1395],
  // 1877 -> 1873 in #234: identity injection moved from did-navigate/dom-ready executeJavaScript
  // to the frame preload registered on each session, removing the navigation-time injection block.
  ['main/browser-manager.ts', 1873],
  // 1672 -> 1673 in #193 cut 1 (the status door's import). 1673 -> 1642 in #194: the conversation's 49
  // direct writes left the file for `session-owner.ts`, and this is the measured net (-31 logic). The one
  // line the first cut borrowed is paid back by that cut, not by deleting a line to hit a number.
  // 1642 -> 1516 in #196 cut A: the skill writer and the offer writer are the shared background turn now
  // (`background-turn.ts`), taking `firstJsonObject` and the two constants with them: 130 logic out, 4 in at
  // the widened call site. Measured, not counted from the design note.
  // 1516 -> 1515 in #198: `saveSkillFile` delegates the write (and the final-newline rule) instead of writing
  // in place. One line, because this cut moves a rule to one home rather than shrinking the file.
  // 1515 -> 1468 in #199 cut B: the skills folder left for `skill-store.ts` - the catalogue reader, the one
  // write, and the two offer helpers (46 logic out, and the six call sites now name the store).
  // 1468 -> 1395 in #202 cut C: `offerSkillFromRequest` left for `skill-proposal.ts` (the four-outcome contract),
  // and the save block became `store.create` - the free-id choice, the lock and the atomic write are one call.
  // 1395 -> 1374 in #203: `exclusiveAction` and `stopping` are the gate's own state now, and the five call sites
  // name a door (`claimExclusive` / `releaseExclusive` / `withExclusive` / `exclusiveConflict`) instead of
  // composing the rule with two module-level inputs themselves. Measured, not counted from the card.
  // 1374 -> 1368 in #205: the four-line "a different conversation is on screen now" ritual (16 logic lines at
  // four call sites) became one call to `resetConversationScopedState()` - measured net -6.
  // 1368 -> 1169 in #209: the six-function skill-write pipeline (199 logic) left for `skill-write.ts`; the
  // entry point now constructs it with the run/publication host. Measured, not the card's arithmetic.
  // 1169 -> 1165 in the Lane B pi SDK cutover: chat-file helpers, the system prompt and the pi failure
  // classifier left the entry point for `pi/chat-files.ts`, `system-prompt.ts` and `pi/runtime-failure.ts`.
  // 1165 -> 1201 in #235: the per-chat queue port, in-place retry, and queue-removal wiring.
  // 1201 -> 1213 in #237: the durable CLI native-session adapter is wired into the CLI host and the two
  // forget paths without adding a field to ChatRuntime or changing the agent protocol.
  // 1213 -> 1216 in #238: install the agent Chromium fetch bridge and ignore its RPC frames.
  // 1216 -> 1219 in #238: the host handshake enables the bridge only in the real utility process.
  ['agent/index.ts', 1219],
  // 1965 -> 1983 in #238: proxy/site authentication prompt copy in both catalogs.
  // 1983 -> 1997 in #257: reset-to-defaults copy (page/item done, shortcuts reset-all and collisions),
  // seven keys in each catalog.
  ['renderer/src/messages.ts', 1997],
  ['renderer/src/agent-panel.tsx', 1001]
])
const overCeiling = []
const frozenDrift = []
const shrunk = []
for (const file of files) {
  const path = rel(file)
  const frozen = GRANDFATHERED.get(path)
  const text = readFileSync(file, 'utf8')
  const total = text.split(String.fromCharCode(10)).length
  // Raw lines are an upper bound on logic lines, so a file already under the ceiling in total cannot
  // be over it in logic: only the files that could matter are measured.
  if (frozen === undefined && total <= FILE_CEILING) continue
  const logic = logicLines(text)
  if (frozen === undefined && logic > FILE_CEILING) overCeiling.push(`${path} ${logic} logic lines (${total} total)`)
  if (frozen !== undefined && logic !== frozen) frozenDrift.push(frozenMismatch(path, frozen, logic, total, 'the frozen value'))
  if (frozen !== undefined && logic <= FILE_CEILING && !shrunk.includes(path)) shrunk.push(path)
}
const violations = [...overCeiling, ...frozenDrift]
if (shrunk.length > 0) violations.push(`drop from list: ${shrunk.join(', ')}`)
gate(
  'no-file-above-ceiling',
  violations.length === 0,
  violations.length === 0
    ? `ceiling ${FILE_CEILING} logic lines; ${GRANDFATHERED.size} frozen files`
    : violations.join(' | ')
)

/**
 * The composition root stays a composition root. `src/main/index.ts` is the assembly line; the numbers
 * below belong to a tree, not to today: **1,395 logic lines** on `affd309` (2026-12-14, after #151 cut 4
 * moved the internal pages out and collapsed G3's dependency wall). The import count that used to sit here was dropped in `#154`: the 100 in it
 * counted only the first import block (`^import ` up to line 163), while the file has 114 such lines spread to
 * line 186 - a number whose scope nobody could recompute is exactly what `#152` removed from the line above.
 * The gate keeps the ceiling equal to the current count: a file that moves without the number moving
 * is red in either direction, and a reader quoting the numbers above must re-measure first - the same
 * rule the shims table follows.
 * Same measurement as above: a comment added to explain an assembly step is not growth.
 */
const compositionRoot = join(SRC, 'main', 'index.ts')
const rootText = readFileSync(compositionRoot, 'utf8')
const rootTotal = rootText.split(String.fromCharCode(10)).length
const rootLogic = logicLines(rootText)
const ROOT_CEILING = 1395
gate(
  'composition-root-does-not-grow',
  rootLogic === ROOT_CEILING,
  rootLogic === ROOT_CEILING
    ? `src/main/index.ts ${rootLogic} logic lines, ${rootTotal} total (ceiling ${ROOT_CEILING} logic)`
    : frozenMismatch('src/main/index.ts', ROOT_CEILING, rootLogic, rootTotal, 'ROOT_CEILING')
)

/**
 * Family boundaries: modules in the same directory may not import each other.
 *
 * A family is a directory the composition root hands `deps` to (`ipc/*`, `protocol/pages/*`). Two
 * modules in one family importing each other is the first sign the boundary dissolved: the next
 * reader cannot tell which one owns the state, and the third one imports both. What they need to share
 * belongs in that directory's `shared.ts` or one level up - never sideways.
 *
 * Type-only imports are allowed: `import type` is erased, so it couples nothing at runtime and a
 * family's public types have to live somewhere.
 *
 * The list below must equal reality, not merely cover it. An entry for an import that no longer exists
 * is a hole - the day someone writes it again the gate calls it "known" - so fixing one fails this
 * gate until its line is deleted, in the same commit. Measured on 2026-12-12: both families are at
 * zero, because `deps` injection is what makes them independent. The list starts empty for that
 * reason, not because nobody looked.
 */
const FAMILY_DIRS = ['main/ipc', 'main/protocol/pages']
const KNOWN_SIBLING_IMPORTS = []

// `import type ... from './x'` is erased; `import { type A, type B } from './x'` is too, as long as
// every specifier is marked. A side-effect import (`import './x'`) has no `from` and is a value edge.
const IMPORT_CLAUSE = /(^|\n)[ \t]*import\s+([\s\S]*?)\s+from\s*['"]([^'"]+)['"]/g
const SIDE_EFFECT_ONLY = /(^|\n)[ \t]*import\s*['"]([^'"]+)['"]/g
function isTypeOnly(clause) {
  const trimmed = clause.trim()
  if (trimmed.startsWith('type ')) return true
  const named = trimmed.match(/^\{([\s\S]*)\}$/)
  if (named === null) return false
  const specifiers = named[1]
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '')
  return specifiers.length > 0 && specifiers.every((part) => part.startsWith('type '))
}

const siblingImports = []
for (const family of FAMILY_DIRS) {
  const dir = join(SRC, family)
  if (!existsSync(dir)) continue
  for (const file of sourceFiles(dir)) {
    const text = readFileSync(file, 'utf8')
    const here = dirname(file)
    const record = (spec) => {
      if (!spec.startsWith('.')) return
      if (dirname(resolve(here, spec)) !== here) return
      siblingImports.push(`${rel(file)} -> ${spec}`)
    }
    IMPORT_CLAUSE.lastIndex = 0
    let match
    while ((match = IMPORT_CLAUSE.exec(text))) if (!isTypeOnly(match[2])) record(match[3])
    SIDE_EFFECT_ONLY.lastIndex = 0
    while ((match = SIDE_EFFECT_ONLY.exec(text))) record(match[2])
  }
}
siblingImports.sort()
const knownSiblings = [...KNOWN_SIBLING_IMPORTS].sort()
const freshSiblings = siblingImports.filter((entry) => !knownSiblings.includes(entry))
const staleSiblings = knownSiblings.filter((entry) => !siblingImports.includes(entry))
const perFamily = FAMILY_DIRS.map((family) => `${family}=${siblingImports.filter((e) => e.startsWith(`${family}/`)).length}`)
gate(
  'no-sibling-imports',
  freshSiblings.length === 0 && staleSiblings.length === 0,
  [
    freshSiblings.length > 0 ? `new sibling import(s): ${freshSiblings.join(' | ')}` : null,
    staleSiblings.length > 0 ? `known sibling import(s) gone, delete the line(s): ${staleSiblings.join(' | ')}` : null,
    `known=${knownSiblings.length}, ${perFamily.join(', ')}`
  ]
    .filter((part) => part !== null)
    .join('; ')
)

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(results, null, 2))
} else {
  for (const { name, ok, detail } of results) console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}: ${detail}`)
  const failed = results.filter((r) => !r.ok).length
  console.log(failed === 0 ? 'all architecture gates pass' : `${failed} gate(s) failed`)
}
process.exit(results.some((r) => !r.ok) ? 1 : 0)
