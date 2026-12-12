#!/usr/bin/env node
/**
 * A checker for one shape of edit: "this line changed only by inserting a prefix before a name".
 *
 * ## What it is for
 *
 * `#106` moves the session state out of `agent/index.ts`: ~30 names, ~683 references, all of them
 * gaining a `session.` prefix. Two things can go wrong and neither is visible in a suite:
 *
 *   - the prefix lands on a local that happens to share the name (`const { transcript } = card`,
 *     a parameter, a loop binding). It still compiles and now reads module state. Silent.
 *   - a line is edited beyond the prefix, and a 683-line diff is not read closely enough to notice.
 *
 * So the edit gets an instrument: every changed line must be explainable as "delete a line, insert the
 * prefix before a name, nothing else", and the name must be a **reference**, not a binding.
 *
 * ## What it is NOT for
 *
 * It does not find *missing* prefixes. That is the type checker's job: once the field leaves
 * `agent/index.ts`, a bare reference no longer compiles. This tool only answers "was the prefix put in
 * a place where it means what it says". Writing it down here because the next reader will otherwise
 * assume it checks both and trust it for the wrong thing.
 *
 * ## Why a syntax tree and not a lexer
 *
 * The first version scanned the enclosing block for the string `const <name>` and friends. The seat
 * broke it with two six-line fixtures: `function boot({ status })` was silently accepted (the parameter
 * is destructured, so no `const status` exists to find), and `const { transcript: t } = card` was
 * rejected (the name is a property key there, not a binding, so a correct edit was called wrong).
 * The first is fixed here. The second was still wrong in the first version of this file - the flag that
 * marks a destructuring pattern leaked from the object down to its keys, so the key was recorded as a
 * binding. It is fixed now, and both fixtures are tests.
 * Both are consequences of matching text instead of bindings, and there is no end to that list: the
 * shape of the language is not a regular expression. `typescript` here is 7.0.2, the native build,
 * whose JS entry exports `version` and nothing else - no `createSourceFile` - so the parser is
 * `@babel/parser`, which is already a dependency and understands TypeScript.
 *
 * ## Known limitations, and they are why this is a coarse filter rather than a guarantee
 *
 * The scope chain does not cross the expression body of an arrow function. For a shape like
 * `{ key: () => generation }` inside an object literal, a reference to a name captured from the
 * enclosing function is not recognised as local, so a prefix there is **not** reported. Measured on
 * `agent/index.ts` with a naive replace of `generation`: 7 of the 8 affected lines are caught, and
 * 798/811 are missed for exactly this reason.
 *
 * It also does not know about names in type positions, member properties, or object keys when they are
 * not patterns - those are handled by the binding/reference split above, but the split is the babel
 * `inPattern` notion, not full scope resolution.
 *
 * So: use it to ask "did this line only gain a prefix", and read its silence as "no objection found",
 * never as "this edit is correct". An instrument with its blind spots written down can still be used;
 * one without them gets treated as a promise, and this one cannot make promises at 683 lines.
 *
 * ## Usage
 *
 *   node scripts/prefix-diff.mjs <before.ts> <after.ts> --fields a,b,c [--prefix session.] [--no-shadow]
 *   node scripts/prefix-diff.mjs <file.ts> --report-bindings --fields a,b,c
 *
 * Exit codes: 0 clean, 1 a changed line is not a pure prefix insertion or is shadowed, 2 bad usage.
 */
import { readFileSync } from 'node:fs'
import { parse } from '@babel/parser'

const argv = process.argv.slice(2)
const VALUE_FLAGS = new Set(['--fields', '--prefix'])
// Positional arguments skip the value of --fields/--prefix: it does not start with `--`, so a naive
// filter reads it as a third path and every run ends in the usage message.
const paths = []
for (let i = 0; i < argv.length; i += 1) {
  const arg = argv[i]
  if (VALUE_FLAGS.has(arg)) {
    i += 1
    continue
  }
  if (arg.startsWith('--')) continue
  paths.push(arg)
}
const option = (name, fallback) => {
  const at = argv.indexOf(name)
  return at === -1 || at === argv.length - 1 ? fallback : argv[at + 1]
}
const prefix = option('--prefix', 'session.')
const fields = new Set(
  option('--fields', '')
    .split(',')
    .map((f) => f.trim())
    .filter(Boolean)
)
const checkShadow = !argv.includes('--no-shadow')
const reportBindings = argv.includes('--report-bindings')

if (fields.size === 0 || (reportBindings ? paths.length !== 1 : paths.length !== 2)) {
  console.error('usage: node scripts/prefix-diff.mjs <before> <after> --fields a,b,c [--prefix session.] [--no-shadow]')
  console.error('       node scripts/prefix-diff.mjs <file> --report-bindings --fields a,b,c')
  process.exit(2)
}

const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const prefixEscaped = escape(prefix)
const namePattern = [...fields].sort((a, b) => b.length - a.length).map(escape).join('|')

/** Remove the prefix wherever it sits directly before one of the names. */
const unprefix = (line) =>
  line
    // A spread is not a member access: `...session.transcript` must lose its prefix, while
    // `chat.session.transcript` must not. The dot that opens a spread is itself preceded by a dot,
    // which is what tells the two apart - and getting this wrong made every `...transcript` line read
    // as "not a pure prefix insertion" on the first real slice that used one.
    .replace(new RegExp(`(?<=\\.\\.\\.)${prefixEscaped}`, 'g'), '')
    .replace(new RegExp(`(?<![A-Za-z0-9_$?.])${prefixEscaped}(?=(?:${namePattern})(?![A-Za-z0-9_$]))`, 'g'), '')

const parseFile = (path) =>
  parse(readFileSync(path, 'utf8').replace(/\r\n/g, '\n'), {
    sourceType: 'module',
    plugins: ['typescript'],
    ranges: false
  })

const isNode = (value) => value !== null && typeof value === 'object' && typeof value.type === 'string'

/**
 * Walk the tree and classify every identifier of interest as a binding or a reference.
 *
 * `inPattern` is what makes destructuring come out right:
 *   `const { transcript } = card`      shorthand property inside a pattern -> the identifier BINDS
 *   `const { transcript: t } = card`   the key is a plain name -> not a binding, not a reference
 *   `function boot({ status })`        the same rule applies to parameters, for free
 */
const classify = (ast, wanted) => {
  const bindings = []
  const references = []

  const visit = (node, parent, inPattern, inFunction, scopeBindings) => {
    if (!isNode(node)) return
    // Entering a function starts a new scope. Every name it binds counts, not just its parameters:
    // `configure` has `const generation = ++engineGeneration` in its body, and three later lines in the
    // same function read that local. Collecting only parameters missed them, which is why a naive
    // replace of `generation` reported 6 here where the seat counted 8.
    let ownScope = scopeBindings
    if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') {
      ownScope = new Set(scopeBindings)
      const collect = (pattern) => {
        if (!isNode(pattern)) return
        if (pattern.type === 'Identifier') ownScope.add(pattern.name)
        // Same rule as the walker: a non-computed property key is a name, not a binding. `const { transcript: t }`
        // binds `t` only - if the key were collected here, `transcript` would look local to this function
        // and every correct prefix on the module field would be rejected.
        const isObject = pattern.type === 'ObjectProperty' || pattern.type === 'ObjectMethod'
        for (const key of Object.keys(pattern)) {
          if (key === 'loc' || key === 'leadingComments' || key === 'trailingComments') continue
          if (isObject && key === 'key' && pattern.computed !== true) continue
          const value = pattern[key]
          if (Array.isArray(value)) for (const item of value) collect(item)
          else if (isNode(value)) collect(value)
        }
      }
      for (const param of node.params) collect(param)
      // Declarations anywhere in this function's own body (nested functions excluded - they get their
      // own scope when the walk reaches them). Order does not matter for this question: a `let` is
      // visible to the whole block it is declared in, and asking "is this name local here" is not the
      // same as asking "has it been initialised yet".
      const collectDeclarations = (sub) => {
        if (!isNode(sub)) return
        if (sub.type === 'FunctionDeclaration' || sub.type === 'FunctionExpression' || sub.type === 'ArrowFunctionExpression') return
        if (sub.type === 'VariableDeclarator') collect(sub.id)
        if (sub.type === 'CatchClause' && sub.param !== null) collect(sub.param)
        for (const key of Object.keys(sub)) {
          if (key === 'loc' || key === 'leadingComments' || key === 'trailingComments') continue
          const value = sub[key]
          if (Array.isArray(value)) for (const item of value) collectDeclarations(item)
          else if (isNode(value)) collectDeclarations(value)
        }
      }
      for (const key of Object.keys(node)) {
        if (key === 'params' || key === 'loc' || key === 'id' || key === 'leadingComments' || key === 'trailingComments') continue
        const value = node[key]
        if (Array.isArray(value)) for (const item of value) collectDeclarations(item)
        else if (isNode(value)) collectDeclarations(value)
      }
    }
    if (node.type === 'Identifier' && wanted.has(node.name)) {
      const name = node.name
      // A property of another object is not a reference to the field: `chat?.wireHistory` and
      // `chat.wireHistory` both read someone else's member. Optional chaining is a different node type
      // (`OptionalMemberExpression`), and forgetting it is how the first count of this said 7 where the
      // real number was 9 - the two lines with `?.` fell through and were counted as uses of the field.
      const isOtherMember =
        parent !== undefined &&
        parent !== null &&
        (parent.type === 'MemberExpression' || parent.type === 'OptionalMemberExpression') &&
        parent.property === node &&
        parent.computed !== true
      if (isOtherMember) return
      // `inFunction` is what separates the two kinds of binding, and the distinction is the whole
      // point: the module-level `let generation = 0` is the declaration being MOVED, while
      // `const generation = ++engineGeneration` inside a function is a local that the prefix must not
      // touch. Reporting both as "shadowed" would call the module declaration a shadow of itself.
      if (inPattern) bindings.push({ name, line: node.loc.start.line, nested: inFunction })
      else references.push({ name, line: node.loc.start.line, nested: inFunction, shadowedHere: ownScope.has(name) })
    }
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'leadingComments' || key === 'trailingComments') continue
      const value = node[key]
      const childInPattern =
        inPattern ||
        (node.type === 'VariableDeclarator' && key === 'id') ||
        ((node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') && key === 'params') ||
        (node.type === 'CatchClause' && key === 'param') ||
        ((node.type === 'ForOfStatement' || node.type === 'ForInStatement') && key === 'left') ||
        (node.type === 'AssignmentPattern' && key === 'left') ||
        (node.type === 'RestElement' && key === 'argument') ||
        (node.type === 'ObjectProperty' && key === 'value' && inPattern) ||
        (node.type === 'ArrayPattern' && key === 'elements')
      const childInFunction =
        inFunction ||
        node.type === 'FunctionDeclaration' ||
        node.type === 'FunctionExpression' ||
        node.type === 'ArrowFunctionExpression'
      if (Array.isArray(value)) {
        for (const item of value) visit(item, node, childInPattern, childInFunction, ownScope)
      } else if (isNode(value)) {
        visit(value, node, childInPattern, childInFunction, ownScope)
      }
    }
  }

  visit(ast.program, null, false, false, new Set())
  return { bindings, references }
}

if (reportBindings) {
  const { bindings, references } = classify(parseFile(paths[0]), fields)
  const nested = bindings.filter((b) => b.nested)
  const moduleLevel = bindings.filter((b) => !b.nested)
  for (const b of nested) console.log(`SHADOW-BINDING ${b.name} at line ${b.line}`)
  for (const b of moduleLevel) console.log(`MODULE-BINDING ${b.name} at line ${b.line} (the declaration itself, not a shadow)`)
  const shadowedRefs = references.filter((r) => r.shadowedHere)
  for (const r of shadowedRefs) console.log(`SHADOW-REFERENCE ${r.name} at line ${r.line}`)
  console.log(`${nested.length} nested binding(s), ${moduleLevel.length} module-level binding(s), ${references.length} reference(s), ${shadowedRefs.length} shadowed reference(s)`)
  process.exit(0)
}

const before = readFileSync(paths[0], 'utf8').replace(/\r\n/g, '\n').split('\n')
const after = readFileSync(paths[1], 'utf8').replace(/\r\n/g, '\n').split('\n')

// Two ways a prefix can be a lie, and they need different evidence:
//   - the name is BOUND on this line (`const generation = …`, a parameter, a destructured local)
//   - the name is a reference to a LOCAL, because an enclosing function binds it (`generation` inside
//     `refreshEngines(generation: number)`). The first version of this checker only caught the first
//     kind, which is why a naive replace of `generation` reported 2 where the seat counted 8.
const boundOnLine = new Map()
const shadowedRefLines = new Set()
{
  const { bindings, references } = classify(parseFile(paths[0]), fields)
  for (const b of bindings) {
    if (!b.nested) continue
    if (!boundOnLine.has(b.line)) boundOnLine.set(b.line, new Set())
    boundOnLine.get(b.line).add(b.name)
  }
  for (const r of references) if (r.shadowedHere) shadowedRefLines.add(`${r.line}:${r.name}`)
}

const violations = []
const shadowed = []
let changed = 0
const limit = Math.max(before.length, after.length)
for (let i = 0; i < limit; i += 1) {
  const was = before[i]
  const now = after[i]
  if (was === now) continue
  changed += 1
  const where = `line ${i + 1}`
  if (was === undefined || now === undefined) {
    violations.push(`${where}: line added or removed - a pure prefix insertion cannot change the line count`)
    continue
  }
  if (unprefix(now) !== was) {
    // Name the likely cause before the generic verdict. A prefix that lands after `.` or `?.` is being
    // put on another object's property, which is a different mistake from editing the line in some
    // other way - and a reader told only "not a pure prefix insertion" goes looking at the wrong thing.
    if (new RegExp(`(?:\\?\\.|(?<!\\.)\\.)\\s*${prefixEscaped}`).test(now)) {
      violations.push(`${where}: the prefix was added before a member of another object\n    before: ${was.trim()}\n    after:  ${now.trim()}`)
      continue
    }
    violations.push(`${where}: not a pure prefix insertion\n    before: ${was.trim()}\n    after:  ${now.trim()}`)
    continue
  }
  if (checkShadow) {
    const bound = boundOnLine.get(i + 1)
    if (bound !== undefined) {
      for (const name of bound) {
        if (!new RegExp(`${prefixEscaped}${escape(name)}(?![A-Za-z0-9_$])`).test(now)) continue
        shadowed.push(`${where}: ${name} is bound on this line, so the prefix reads the wrong thing\n    ${was.trim()}`)
      }
    }
    for (const name of fields) {
      if (!new RegExp(`${prefixEscaped}${escape(name)}(?![A-Za-z0-9_$])`).test(now)) continue
      if (!shadowedRefLines.has(`${i + 1}:${name}`)) continue
      if (bound !== undefined && bound.has(name)) continue
      shadowed.push(`${where}: ${name} refers to a local bound by an enclosing function\n    ${was.trim()}`)
    }
  }
}

for (const line of violations) console.log(`FAIL ${line}`)
for (const line of shadowed) console.log(`SHADOW ${line}`)
console.log(`${changed} changed line(s); ${violations.length} not a prefix insertion; ${shadowed.length} shadowed`)
process.exit(violations.length === 0 && shadowed.length === 0 ? 0 : 1)
