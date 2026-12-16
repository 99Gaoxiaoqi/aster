import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { parse } from '@babel/parser'
import { session } from '../src/agent/session-state'
import {
  appendMessage,
  appendUnchecked,
  attachChat,
  clearRunStopReasonAtRunStart,
  clearRunStopReasonForConversationSwitch,
  clearRunStopReasonWhenRemovalStopsNothing,
  patchChat,
  patchMessage,
  patchUnchecked,
  recordRunStopReason,
  runStopReason,
  setStatus
} from '../src/agent/session-owner'

/**
 * `session` is the first object in this repository that holds shared mutable state and can be imported
 * from anywhere. The readings that justified creating it (one importer, one owner, same array identity)
 * were all taken by hand while the first slice was being written, and a hand reading is not a guard: it is
 * gone by the next morning, and the next slice copies the template without the discipline.
 *
 * So these are the template's guard rails, deliberately source-text and reference level.
 *
 *   ① one importer    because a second importer is a second writer, and no behavioural test notices
 *   ② one owner       each field lives in the shell exactly once and nowhere else as a `let`
 *   ③ identity        writing through the object keeps the array it was given, and reading it back
 *                     returns that array. Two different failures hide here, measured separately:
 *                       - a getter that returns a copy: `push` lands on a throwaway array
 *                       - a setter that drops what was pushed: the value read back is not what was put in
 *                     A setter that copies on write is *not* caught by the first assertion (reading twice
 *                     returns the same internal array); it shows up in the third, where the pushed value
 *                     is missing from what was read.
 *
 * What this file cannot see: whether code that reads `session.x` reads the same object somebody else
 * writes. That is the compiler's job and it does it - the declarations left `index.ts`, so a bare
 * `transcript` or `wireHistory` there no longer resolves.
 */

const ROOT = process.env.ASTER_REPO_ROOT ?? ''
if (ROOT === '') throw new Error('the test runner must pass ASTER_REPO_ROOT')

const ARRAY_FIELDS = ['wireHistory', 'transcript', 'queue'] as const
const SCALAR_FIELDS = [
  'runtimeError',
  'runtimeFailure',
  'engineGeneration',
  'generationToken',
  'generation',
  'status',
  'selection',
  'selectionProvisional',
  'selectionRevision',
  'chat',
  'engines',
  'engineCatalog',
  'unavailableEngines',
  'piSupportKnown',
  'cliProbeRetries',
  'stateRevision',
  'mcpProblem'
] as const
const ALL_FIELDS = [...ARRAY_FIELDS, ...SCALAR_FIELDS]
/** The two halves of one fact, written only by `runtime-error.ts` - see the exception in ②. */
const RUN_ERROR_FIELDS = ['runtimeError', 'runtimeFailure'] as const

const walk = (dir: string, out: string[] = []): string[] => {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, out)
    else if (full.endsWith('.ts') || full.endsWith('.tsx')) out.push(full)
  }
  return out
}

const sources = walk(path.join(ROOT, 'src')).map((file) => ({
  file: path.relative(ROOT, file).replace(/\\/g, '/'),
  text: readFileSync(file, 'utf8')
}))

const read = (relative: string): string => {
  const found = sources.find((entry) => entry.file === relative)
  assert.ok(found !== undefined, `${relative} must exist`)
  return found.text
}


/**
 * Names declared at the top level of a module: `Program.body`, including `export const`.
 *
 * A function-local declaration is in some other node's body, which is why it does not appear here - the
 * distinction the two text-based attempts could not make.
 */
/**
 * Every top-level `let` / `var` in a file, by name (a `const` binding cannot be reassigned, so it is not a ledger). The narrow version above answers "is this field declared
 * here"; this one answers "does this file keep any module-level state at all", which is the question the
 * seat put to #56 after ② turned out to be blind to a `let` in a brand-new file.
 */
const topLevelVariables = (text: string): string[] => {
  let ast
  try {
    ast = parse(text, { sourceType: 'module', plugins: ['typescript', 'jsx'] })
  } catch (error) {
    // Not `return []`: a file that cannot be parsed would then report zero module-level lets, which is
    // the answer this helper exists to disprove. tsc is already failing on it; this assertion should
    // fail too rather than go quiet.
    assert.fail(`could not parse the file it was given: ${String(error)}`)
  }
  const names: string[] = []
  for (const node of ast.program.body) {
    const declaration = node.type === 'ExportNamedDeclaration' && node.declaration != null ? node.declaration : node
    if (declaration.type !== 'VariableDeclaration') continue
    if (declaration.kind === 'const') continue
    for (const declarator of declaration.declarations) {
      if (declarator.id.type === 'Identifier') names.push(declarator.id.name)
    }
  }
  return names
}

// An initial value that *is* a function. TypeScript can wrap it (`const f = (() => 1) as F`), so the
// wrapper is unwrapped rather than missed: a check that only looks at the top node would let a cast hide a
// function and re-break the case this narrowing exists for.
const isFunctionValue = (node: unknown): boolean => {
  if (node === null || typeof node !== 'object') return false
  const candidate = node as { type?: string; expression?: unknown }
  if (candidate.type === 'TSAsExpression' || candidate.type === 'TSSatisfiesExpression' || candidate.type === 'TSNonNullExpression') {
    return isFunctionValue(candidate.expression)
  }
  return candidate.type === 'ArrowFunctionExpression' || candidate.type === 'FunctionExpression'
}

const topLevelDeclarations = (text: string, name: string): Array<{ name: string; line: number }> => {
  let ast
  try {
    ast = parse(text, { sourceType: 'module', plugins: ['typescript', 'jsx'] })
  } catch {
    // A file this parser cannot read is a file tsc and the architecture gates are already failing on, and
    // this assertion does not repeat their work. Written down because a silent `[]` looks like deliberate
    // leniency, and the next reader deserves to know it is a division of labour rather than a choice.
    return []
  }
  const found: Array<{ name: string; line: number }> = []
  for (const node of ast.program.body) {
    const declaration = node.type === 'ExportNamedDeclaration' && node.declaration != null ? node.declaration : node
    if (declaration.type !== 'VariableDeclaration') continue
    for (const declarator of declaration.declarations) {
      if (declarator.id.type === 'Identifier' && declarator.id.name === name) {
        // This counts one *state* under this name, not one *identifier* under it. Three rules, and each one
        // is a reading that a name-only test got wrong:
        //   const/export const + a function initial value  -> not a ledger. `src/agent/engines.ts` exports
        //     `engineCatalog` as an arrow function; counting it made this assertion fire on a collision.
        //   let/var + a function initial value            -> still a ledger, because it can be reassigned.
        //   const + state, an object literal, or a snapshot -> still a ledger. That is exactly the
        //     `const engineCatalog = session.engineCatalog` shape this assertion exists to catch.
        if (declaration.kind === 'const' && isFunctionValue(declarator.init)) continue
        // The line number matters: a failure that says only "somewhere in this file" turns a reading into a
        // grep for the person who has to act on it.
        found.push({ name, line: declarator.loc?.start.line ?? 0 })
      }
    }
  }
  return found
}
const index = read('src/agent/index.ts')
const shell = read('src/agent/session-state.ts')
const runtimeErrorModule = read('src/agent/runtime-error.ts')

test('① the shell has exactly four importers: the reader, the run-error writer, the status door, and the skill-write door', () => {
  const importers = sources.filter((entry) => /from\s+['"][^'"]*session-state['"]/.test(entry.text))
  // Two, not one, since #56: `runtime-error.ts` sets `runtimeError` and `runtimeFailure` together, and
  // being the setter means being an importer. Three since #193: `session-owner.ts` is the one place
  // allowed to write `status`, and a door that does not import the shell is not a door. Four since #209:
  // the moved skill-write pipeline reads the generation token and the open chat. The reason the count is
  // pinned has not changed - another importer is another writer, and this list is where that decision has
  // to be recorded.
  assert.deepEqual(
    importers.map((entry) => entry.file),
    ['src/agent/index.ts', 'src/agent/runtime-error.ts', 'src/agent/session-owner.ts', 'src/agent/skill-write.ts'],
    'a second importer is a second writer: pin it here rather than discovering it later'
  )
  // And the second writer holds no state of its own: every value it touches is a `session.*` assignment.
  // Without this, the same shape that ② cannot see in a new file (a module-level `let`) could live here
  // and the pair would silently split again.
  assert.deepEqual(
    topLevelVariables(read('src/agent/runtime-error.ts')),
    [],
    'runtime-error.ts is a writer, not a store: no module-level variables'
  )
})

test('② every field is declared once, in the shell, and no longer as a let in index.ts', () => {
  for (const field of ALL_FIELDS) {
    // Ask the parser what is at the top level, rather than matching text.
    //
    // Two text versions came before this and both were wrong in opposite directions. `^\s*(let|const|var)`
    // counted a `const queue = ...` inside a function as a second ledger - two such locals exist in this
    // repository. Anchoring at column zero fixed that and introduced an assumption instead: leading
    // whitespace is not syntax, so a top-level declaration written with indentation is still top-level,
    // and the anchored pattern misses it silently. `Program.body` has neither problem.
    const declarations = sources
      .filter((entry) => entry.text.includes(field))
      .flatMap((entry) => topLevelDeclarations(entry.text, field).map((found) => `${entry.file}:${found.line}`))
    assert.deepEqual(
      declarations,
      [],
      `${field} is a property of the shell now; a let anywhere else is a second ledger`
    )
    // Array fields must keep their bracket: `transcript: null` is not a state shell property, and while
    // ③ would catch it at runtime, this assertion exists to catch it in the text. Scalars have nothing to
    // require, so they match on the name alone.
    const shape = (ARRAY_FIELDS as readonly string[]).includes(field) ? '\\s*\\[' : ''
    const properties = shell
      .split('\n')
      .filter((line) => new RegExp(`^\\s*${field}:${shape}`).test(line))
    assert.equal(properties.length, 1, `${field}: expected one property initialiser in the shell, found ${properties.length}`)
    if ((RUN_ERROR_FIELDS as readonly string[]).includes(field)) {
      // One exception, and it is a narrowing rather than a relaxation: the message and the failure are
      // one fact, so exactly one module writes them - a direct assignment in `index.ts` is how the two
      // drift apart, and the second assertion is what makes that drift a failure instead of a review note.
      assert.match(runtimeErrorModule, new RegExp(`session\\.${field}`), `runtime-error.ts must write ${field} through the shell`)
      assert.doesNotMatch(index, new RegExp(`session\\.${field}\\s*=[^=]`), `index.ts must not assign ${field}: the pair is written only through runtime-error.ts`)
    } else {
      assert.match(index, new RegExp(`session\\.${field}`), `index.ts must reach ${field} through the shell`)
    }
  }
})

test('③ writing through the shell keeps the array identity it was given', () => {
  for (const field of ARRAY_FIELDS) {
    const before = session[field] as unknown[]
    assert.ok(Array.isArray(before), `${field} starts as an array`)
    const marker = { role: 'user', content: `identity probe ${field}` } as unknown as (typeof before)[number]
    ;(session[field] as unknown[]).push(marker)
    // A getter returning a copy fails here: the array read back is not the one pushed to.
    assert.equal(session[field] as unknown[], before, `${field}: reading must return the same array, not a copy`)
    // A setter that drops the write fails here: the value pushed is not present afterwards.
    assert.equal((session[field] as unknown[]).at(-1), marker, `${field}: the value pushed must survive the round trip`)
    ;(session[field] as unknown[]).pop()
    assert.equal((session[field] as unknown[]).length, before.length, `${field}: the probe is removed again`)
  }
})

// A scalar has no reference identity, so the assertion above would be vacuously true if it were applied
// here - the seat caught that before this field moved. What does have teeth for a scalar is that the value
// put in is the value read back, including `undefined`, which is the value this field holds most of the
// time and the one a `?? default` or a `|| fallback` in a future setter would quietly replace.
test('③-b a scalar field returns the value it was given, undefined included', () => {
  for (const field of SCALAR_FIELDS) {
    const original = session[field]
    session[field] = 'probe' as never
    assert.equal(session[field], 'probe', `${field}: the value written must come back unchanged`)
    session[field] = undefined as never
    assert.equal(session[field], undefined, `${field}: undefined must survive too, not become a default`)
    session[field] = original as never
  }
})

// Function members are not state and do not belong in the shell: moving a function in turns a call into a
// method, which is a different change with a different reading. Cheap to check, so it cannot drift in.
test('④ the shell holds state only, no functions', () => {
  // Text matching was the first attempt and it missed `get runtimeErrorSafe() {}` entirely: no arrow, no
  // `function` keyword, and the shell still passed. Asking the parser what each property IS removes the
  // question of which spellings I remembered to list.
  const inner = shell.slice(shell.indexOf('export const session = {'))
  const object = parse(`(${inner.slice(inner.indexOf('{'))})`, { sourceType: 'module', plugins: ['typescript'] })
  const literal = object.program.body[0]
  assert.ok(literal !== undefined && literal.type === 'ExpressionStatement', 'the shell object literal must parse')
  const properties = literal.expression.type === 'ObjectExpression' ? literal.expression.properties : []
  for (const property of properties) {
    assert.equal(
      property.type,
      'ObjectProperty',
      `${property.type} belongs in the shell only as plain state; a method or accessor turns a read into a call`
    )
    const value = property.type === 'ObjectProperty' ? property.value : undefined
    assert.ok(
      value !== undefined && !/Function|Arrow/.test(value.type),
      'a function member does not belong in the shell: moving it in changes a call into a method'
    )
  }
})

// ⑤ `generation` has two readers outside this file, and neither is a state snapshot: a port member
// (`generation: () => ...`) and the value `beginStop` returns. Both must read the shell when they are
// *called*, not capture its value when the closure is built - a captured number would freeze the port at
// whatever the generation happened to be, and nothing would fail, because a stale number is still a number.
//
// This is a shape assertion, not a behavioural one: the object that holds the port member is built inside
// a file with no exports, so a test cannot call it. Stated plainly here so the next reader does not
// mistake green for "the port was exercised".
test('⑤ the generation port member and beginStop read the shell at call time', () => {
  const ast = parse(index, { sourceType: 'module', plugins: ['typescript', 'jsx'] })
  const isShellRead = (node: unknown): boolean => {
    const value = node as { type?: string; object?: { type?: string; name?: string }; property?: { name?: string } }
    return (
      value?.type === 'MemberExpression' &&
      value.object?.type === 'Identifier' &&
      value.object.name === 'session' &&
      value.property?.name === 'generation'
    )
  }
  const found: string[] = []
  const walk = (node: unknown): void => {
    if (node === null || typeof node !== 'object') return
    if (Array.isArray(node)) {
      for (const item of node) walk(item)
      return
    }
    const typed = node as { type?: string; key?: { name?: string }; value?: unknown; argument?: unknown }
    if (typed.type === 'ObjectProperty' && typed.key?.name === 'generation') {
      const value = typed.value as { type?: string; body?: unknown }
      found.push(value?.type === 'ArrowFunctionExpression' && isShellRead(value.body) ? 'port' : 'port-wrong')
    }
    if (typed.type === 'ReturnStatement' && isShellRead(typed.argument)) found.push('return')
    for (const key of Object.keys(typed)) {
      if (key === 'loc') continue
      walk((typed as Record<string, unknown>)[key])
    }
  }
  walk(ast.program)
  // Exactly one of each: the object literal member, and beginStop's return.
  assert.equal(found.filter((kind) => kind === 'port').length, 1, `expected one port member reading the shell, saw ${JSON.stringify(found)}`)
  assert.equal(found.filter((kind) => kind === 'port-wrong').length, 0, 'a port member that captures the value instead of reading it')
  assert.equal(found.filter((kind) => kind === 'return').length, 1, 'beginStop must return the shell value')
})

// ③-null: `chats` is null until the composition root wires storage, and seventeen of the readers branch on
// that null. Give it a default - `new ChatStore(...)` or `?? new ChatStore()` - and every one of those
// branches stops being reachable, with nothing red anywhere. That is the only way this field can die quietly,
// so the initial value is asserted rather than described.
test('③-null the storage field starts as a literal null, not a convenience instance', () => {
  const inner = shell.slice(shell.indexOf('export const session = {'))
  const object = parse(`(${inner.slice(inner.indexOf('{'))})`, { sourceType: 'module', plugins: ['typescript'] })
  const literal = object.program.body[0]
  assert.ok(literal !== undefined && literal.type === 'ExpressionStatement', 'the shell must parse')
  const properties = literal.expression.type === 'ObjectExpression' ? literal.expression.properties : []
  const chats = properties.find((property) => property.type === 'ObjectProperty' && property.key.type === 'Identifier' && property.key.name === 'chats')
  assert.ok(chats !== undefined && chats.type === 'ObjectProperty', 'the shell must declare chats')
  // `null as ChatStore | null` wraps the literal in a TSAsExpression; strip it before judging.
  const value = chats.type === 'ObjectProperty' && chats.value.type === 'TSAsExpression' ? chats.value.expression : chats.value
  assert.equal(value.type, 'NullLiteral', `chats must start as null, found ${value.type}`)
})

// ⑥ The status field reaches the renderer through `currentState()`, and there it cannot be a shorthand: an
// object shorthand can only name a binding in scope, so `{ status }` became `{ status: session.status }`.
// That expansion makes the *key* part of the cross-process protocol - the renderer looks for `status`. Rename
// it, or collapse it back to a shorthand, and the value still has the right type while the field silently
// stops arriving.
//
// This is a text assertion, not an AST one like ⑤, and that is a deliberate downgrade I want visible: it pins
// the exact line rather than the property's shape. It is weaker, and it is enough for the failure above.
test('⑥ the state snapshot still sends the key called status, reading from the shell', () => {
  const occurrences = index.split('\n').filter((line) => /^\s*status: session\.status,\s*$/.test(line))
  assert.equal(occurrences.length, 1, `expected one "status: session.status," in the snapshot, found ${occurrences.length}`)
})

// ⑦ The status field has one writer. `#190` measured 18 write points in 12 functions before this file
// existed, and nothing that said which transitions existed - so "who sets status" was answerable only by
// reading all 2,183 lines. The door is `src/agent/session-owner.ts`; this assertion is what makes the door
// hold after the slice is over, and it is deliberately a *count of sites*, not a shape: a caller that
// copies the assignment back in is the exact regression.
//
// It was red with 18 call sites plus the door's own line when it was written, which is the only reading
// that proves it is looking at anything. A source assertion that has never been red is a comment.
test('⑦ `session.status =` exists only in the door, never in a caller', () => {
  const writes = sources.flatMap((entry) => {
    const lines = entry.text.split('\n')
    return lines
      .map((line, position) => ({ file: entry.file, line: position + 1, text: line }))
      .filter((row) => /session\.status\s*=(?!=)/.test(row.text))
      .map((row) => `${row.file}:${row.line}`)
  })
  // The file and the count, not the line: an exact line number turns every comment edit in the door into a
  // red test that says nothing about callers. The list goes in the message either way, so whoever reads the
  // failure still gets `file:line` for each one.
  assert.deepEqual(
    writes.map((entry) => entry.split(':')[0]),
    ['src/agent/session-owner.ts'],
    `status is written only through setStatus(); a direct assignment here is a second writer: ${JSON.stringify(writes)}`
  )
  assert.equal(writes.length, 1, `the door writes status once, in setStatus: ${JSON.stringify(writes)}`)
})

// ⑦-b The table has teeth in both directions: the edges the code takes are allowed, and the one edge with
// no call site is refused. Asserted separately from ⑦ because they fail for different reasons - ⑦ says
// "nobody else writes it", this says "the door is not a plain setter with a nicer name".
test('⑦-b the door allows the edges the code takes and refuses the one it does not', () => {
  const original = session.status
  const asStatus = (value: string): never => value as never
  try {
    session.status = asStatus('idle')
    setStatus('error', 'test: idle -> error is continueQueue\'s ending (:674)')
    assert.equal(session.status, 'error')
    setStatus('running', 'test: error -> running is a new prompt after a failure (:610)')
    assert.equal(session.status, 'running')
    setStatus('running', 'test: running -> running is the next tool round (:1080)')
    assert.equal(session.status, 'running')
    setStatus('error', 'test: a failing round (:660)')
    assert.equal(session.status, 'error')
    assert.throws(
      () => setStatus('error', 'test: no call site produces error -> error'),
      /refusing error -> error/,
      'error -> error has no call site and must be refused rather than silently kept'
    )
    assert.equal(session.status, 'error', 'a refused edge must leave the field alone')
    setStatus('idle', 'test: stop ends a run (:857)')
    assert.equal(session.status, 'idle')
  } finally {
    session.status = original
  }
})

// ⑧ The conversation fields have one writer each, and it is the door. `#190` counted these by hand on
// `f26701e` and got three of them wrong (a `grep` that also matches `===` is where "17 chat writes" came
// from; the assignment count is 14). The count below is the one this cut measured on `361e83f`, and it is
// pinned per field so that a ninth door has to be a decision instead of a diff nobody reads.
//
// It was red with 49 sites when it was written - 22 `transcript`, 14 `chat`, 7 + 6 `wireHistory` - which is
// the only reading that proves it is looking at anything.
const WRITE_SHAPES: Array<{ field: string; pattern: RegExp }> = [
  // Nested writes first: `session.chat.messages = ...` must not be filed under `session.chat = ...`.
  { field: 'chat.messages', pattern: /session\.chat\.messages\s*=(?!=)/ },
  { field: 'chat.wireHistory', pattern: /session\.chat\.wireHistory\s*=(?!=)/ },
  { field: 'wireHistory.push', pattern: /session\.wireHistory\.push\s*\(/ },
  {
    field: 'array mutation',
    pattern: /session\.(transcript|wireHistory)\s*\.\s*(push|pop|shift|unshift|splice|sort|reverse|fill|copyWithin)\s*\(/
  },
  { field: 'transcript', pattern: /session\.transcript\s*=(?!=)/ },
  { field: 'chat', pattern: /session\.chat\s*=(?!=)/ },
  { field: 'wireHistory', pattern: /session\.wireHistory\s*=(?!=)/ }
]

test('⑧ `session.transcript|chat|wireHistory` are written only in the door, count per field', () => {
  const byField = new Map<string, string[]>(WRITE_SHAPES.map((shape) => [shape.field, []]))
  for (const entry of sources) {
    const lines = entry.text.split('\n')
    for (let position = 0; position < lines.length; position += 1) {
      // One line, one bucket: the first shape that matches owns it, so `wireHistory.push` is not also
      // counted as an array mutation and the totals stay meaningful.
      const text = lines[position]!
      // A comment that names the shape ('session.chat = ...') is not a write. Without this, the door's own
      // header was counted as a seventh transcript write, and a reader would have to re-derive the table by
      // hand to know which numbers were real.
      if (/^\s*(\*|\/\/)/.test(text)) continue
      const shape = WRITE_SHAPES.find((candidate) => candidate.pattern.test(text))
      if (shape !== undefined) byField.get(shape.field)!.push(`${entry.file}:${position + 1}`)
    }
  }
  const files = [...new Set([...byField.values()].flat().map((hit) => hit.split(':')[0]))]
  assert.deepEqual(files, ['src/agent/session-owner.ts'], `the conversation is written only through the door: ${JSON.stringify([...byField])}`)
  const counts = Object.fromEntries([...byField].map(([field, hits]) => [field, hits.length]))
  assert.deepEqual(
    counts,
    { 'chat.messages': 0, 'chat.wireHistory': 0, 'wireHistory.push': 1, 'array mutation': 0, transcript: 6, chat: 2, wireHistory: 2 },
    `a new write shape in the door is a decision, not a diff: ${JSON.stringify([...byField])}`
  )
})

// ⑨ Every exit has a real caller, and this is the assertion that keeps it that way. `#190` refused to build
// `appendUnchecked`/`patchUnchecked` in cut 1 for exactly one reason: an exit with no caller is a back door
// nobody has audited. Cut 2 owes the same discipline in reverse - the doors are only a door while the call
// sites actually go through them.
const DOOR_CALLERS: Array<{ door: string; sites: number }> = [
  // `configure` attaches twice: once for the record it just reloaded (the running->stopped rewrite) and
  // once after the selection is chosen. The first count I wrote in the commit body said seven; the door's
  // own caller count said eight, which is what this assertion is for.
  { door: 'attachChat', sites: 8 },
  { door: 'patchChat', sites: 8 },
  { door: 'replaceConversation', sites: 1 },
  { door: 'appendMessage', sites: 7 },
  { door: 'appendWire', sites: 6 },
  { door: 'appendUnchecked', sites: 1 },
  { door: 'patchMessage', sites: 2 },
  { door: 'patchUnchecked', sites: 4 }
]

test('⑨ every exit in the door has call sites in index.ts and skill-write.ts, at the counted number', () => {
  const callers = [index, read('src/agent/skill-write.ts')].join('\n')
  const actual = Object.fromEntries(
    DOOR_CALLERS.map(({ door }) => [door, callers.split('\n').filter((line) => line.includes(`${door}(`)).length])
  )
  assert.deepEqual(
    actual,
    Object.fromEntries(DOOR_CALLERS.map(({ door, sites }) => [door, sites])),
    'an exit with no caller is a back door; a caller that vanished is a write that went around the door'
  )
})

// ⑩-⑫ The doors' own behaviour. ⑧ and ⑨ are source assertions, and a source assertion cannot tell whether
// `attachChat` adopts the record's arrays or copies them - only that it is the only place that assigns.
test('⑩ attachChat adopts the record\'s own arrays, and null means two empty arrays', () => {
  const saved = { chat: session.chat, transcript: session.transcript, wireHistory: session.wireHistory }
  try {
    const record = {
      version: 1 as const,
      id: 'probe-chat',
      name: 'probe',
      createdAt: 1,
      updatedAt: 1,
      messages: [],
      wireHistory: []
    }
    attachChat(record)
    assert.equal(session.chat, record)
    assert.equal(session.transcript, record.messages, 'a copy here splits the conversation in two')
    assert.equal(session.wireHistory, record.wireHistory)
    attachChat(null)
    assert.equal(session.chat, null)
    assert.deepEqual(session.transcript, [])
    assert.deepEqual(session.wireHistory, [])
  } finally {
    session.chat = saved.chat
    session.transcript = saved.transcript
    session.wireHistory = saved.wireHistory
  }
})

test('⑪ patchChat changes fields, removes a field given undefined, and refuses when no chat is open', () => {
  const saved = { chat: session.chat, transcript: session.transcript, wireHistory: session.wireHistory }
  try {
    attachChat({
      version: 1,
      id: 'probe-chat',
      name: 'probe',
      createdAt: 1,
      updatedAt: 1,
      messages: [],
      wireHistory: [],
      effort: 'high'
    })
    const before = session.transcript
    patchChat({ name: 'renamed' })
    assert.equal(session.chat?.name, 'renamed')
    assert.equal(session.transcript, before, 'a chat field must not touch the arrays')
    patchChat({ effort: undefined })
    assert.equal('effort' in (session.chat as object), false, 'undefined removes the field rather than storing it')
    attachChat(null)
    assert.throws(() => patchChat({ name: 'nowhere' }), /no chat is open/, 'a patch with no chat is a call-ordering bug')
  } finally {
    session.chat = saved.chat
    session.transcript = saved.transcript
    session.wireHistory = saved.wireHistory
  }
})

test('⑫ the checked exits refuse what the unchecked ones are allowed to do', () => {
  const saved = { chat: session.chat, transcript: session.transcript, wireHistory: session.wireHistory }
  try {
    const message = (id: string): { id: string; role: 'assistant'; text: string; startedAt: number } => ({ id, role: 'assistant', text: '', startedAt: 1 })
    attachChat(null)
    appendMessage(message('a'))
    assert.throws(() => appendMessage(message('a')), /already has a message with id a/, 'a duplicate id makes every patch ambiguous')
    // The same call through the unchecked exit is allowed - that is the difference the name promises.
    appendUnchecked(message('a'))
    assert.equal(session.transcript.filter((entry) => entry.id === 'a').length, 2)
    assert.throws(() => patchMessage('missing', { text: 'x' }), /no message missing/, 'a caller that believes the message is there deserves to know it is not')
    patchMessage('a', { text: 'patched' })
    assert.equal(session.transcript.filter((entry) => entry.id === 'a' && entry.text === 'patched').length, 2, 'patchMessage patches every match: one more reason ids are unique')
    // Predicate patches may match nothing: the stop sweeps run over transcripts with nothing to sweep.
    patchUnchecked((entry) => entry.id === 'nothing-matches', () => ({ text: 'x' }))
    assert.equal(session.transcript.length, 2)
  } finally {
    session.chat = saved.chat
    session.transcript = saved.transcript
    session.wireHistory = saved.wireHistory
  }
})

// ⑬ The exclusivity gate's two fields left their old homes in #203: `exclusiveAction` was a scalar on the
// shell, `stopping` a module-level `let` in index.ts. Both are private to `session-owner.ts` now, and it is
// the only file allowed to write either. Same discipline as ⑦ and ⑧: a count of sites, not a shape - a
// caller that puts one assignment back is the exact regression this exists to catch.
//
// The counts differ by field for a reason worth keeping: `stopping` is counted with its declaration
// (`let stopping = false`) because that line is also a write, while `exclusiveAction` is declared with a
// type annotation and so is not matched by the assignment pattern. Both are asserted, not inferred.
test('⑬ the exclusivity gate is written only inside session-owner.ts', () => {
  // Comment lines are skipped here for the same reason ⑧ skips them: the door's own header names the old
  // `session.exclusiveAction` shape when it explains the move, and that sentence is not a write.
  const shellReaders = sources
    .filter((entry) =>
      entry.text
        .split('\n')
        .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
        .some((line) => /session\.exclusiveAction/.test(line))
    )
    .map((entry) => entry.file)
  assert.deepEqual(shellReaders, [], 'exclusiveAction left the shell in #203; a session.exclusiveAction anywhere is a second ledger')

  // Scoped to `src/agent`: `main/cloudflared.ts` has its own `private stopping` field on the Tunnel class,
  // which is a different fact with the same word. A gate that forbade that name anywhere would be a gate
  // somebody deletes.
  const agentSources = sources.filter((entry) => entry.file.startsWith('src/agent/'))
  const sites = (pattern: RegExp): string[] =>
    agentSources.flatMap((entry) =>
      entry.text
        .split('\n')
        .map((line, position) => ({ file: entry.file, line, position }))
        .filter((row) => !/^\s*(\*|\/\/)/.test(row.line))
        .filter((row) => pattern.test(row.line))
        .map((row) => `${row.file}:${row.position + 1}`)
    )

  const stopping = sites(/\bstopping\s*=(?!=)/)
  assert.deepEqual(
    [...new Set(stopping.map((hit) => hit.split(':')[0]))],
    ['src/agent/session-owner.ts'],
    `stopping is the gate's own state: ${JSON.stringify(stopping)}`
  )
  assert.equal(stopping.length, 3, `one declaration plus beginStopWait and endStopWait: ${JSON.stringify(stopping)}`)

  const claims = sites(/\bexclusiveAction\s*=(?!=)/)
  assert.deepEqual(
    [...new Set(claims.map((hit) => hit.split(':')[0]))],
    ['src/agent/session-owner.ts'],
    `exclusiveAction is the gate's own state: ${JSON.stringify(claims)}`
  )
  assert.equal(claims.length, 2, `claimExclusive sets it and releaseExclusive clears it: ${JSON.stringify(claims)}`)

  const owner = topLevelVariables(read('src/agent/session-owner.ts')).sort()
  assert.deepEqual(
    owner,
    ['currentRunStopReason', 'exclusiveAction', 'stopping'],
    'the door is where the gate and the run-ending reason live as module state'
  )
})


// ⑭ #205 collapsed the four-line "new conversation" ritual into `resetConversationScopedState()`, and the
// `#203` verification is the reason this assertion exists: deleting the `endStopWait()` from `sendNowHost`'s
// `finally` left all 29 relevant tests green. The door was correct; nothing measured that its call sites were
// still there. This is that measurement, in counts on source text - the behaviour lives in `index.ts`, which
// throws on import without an Electron parent port, so no behavioural test in this suite can see the removal.
test('⑭ the chat switches share one reset, and the stop-wait flag keeps both of its call sites', () => {
  const index = read('src/agent/index.ts')
  const code = (text: string): string =>
    text
      .split('\n')
      .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
      .join('\n')
  const count = (text: string, pattern: RegExp): number => (text.match(pattern) ?? []).length

  // The four switches call one function, and that function is defined once: one definition plus four calls.
  assert.equal(count(code(index), /function resetConversationScopedState\(\): void/g), 1, 'the reset is defined once')
  assert.equal(count(code(index), /resetConversationScopedState\(\)(?!:)/g), 4, 'newChat / openChat / deleteChat / branchChat all call it')

  // What only the reset may clear: the queue and the stop reason (4 -> 1 and 7 -> 4 on the #205 base).
  const queueWrites = code(sources.map((entry) => entry.text).join('\n')).match(/session\.queue = \[\]/g) ?? []
  assert.equal(queueWrites.length, 1, 'one place empties the queue: the reset')
  const stopReasonWrites = code(sources.map((entry) => entry.text).join('\n')).match(/currentRunStopReason = /g) ?? []
  assert.equal(stopReasonWrites.length, 1, 'every exit and the real write funnel through one owner assignment')
  assert.equal(count(code(index), /currentRunStopReason = /g), 0, 'index.ts has no direct write left')

  // The stop-wait flag: opened once and closed once per site (send-now take-over, and a person's Stop).
  assert.equal(count(code(index), /beginStopWait\(\)/g), 2, 'sendNowHost.beginStop and stop() both open the wait')
  assert.equal(count(code(index), /endStopWait\(\)/g), 2, 'both finally blocks close it; deleting one is the regression #203 found')
})

// ⑮ #208 moved the run-ending reason beside `stopping`. The three clear events have separate names because a
// caller has to say which event it is handling; the single assignment underneath is what makes this a door
// rather than three private copies. The behavioural half drives all three exits and the real write, because a
// count alone cannot tell a function that clears from one that returns early.
test('⑮ the run-ending reason has one write point and three named clear exits', () => {
  const owner = read('src/agent/session-owner.ts')
  const index = read('src/agent/index.ts')
  const agentSources = sources.filter((entry) => entry.file.startsWith('src/agent/'))
  const writes = agentSources.flatMap((entry) =>
    entry.text
      .split('\n')
      .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
      .filter((line) => /\bcurrentRunStopReason\s*=(?!=)/.test(line))
      .map((line) => `${entry.file}:${line.trim()}`)
  )
  assert.deepEqual(writes, ['src/agent/session-owner.ts:currentRunStopReason = next'], 'only the owner setter assigns the field')

  for (const exit of [
    'clearRunStopReasonAtRunStart',
    'clearRunStopReasonForConversationSwitch',
    'clearRunStopReasonWhenRemovalStopsNothing'
  ]) {
    assert.equal((owner.match(new RegExp(`export function ${exit}\\(\\)`, 'g')) ?? []).length, 1, `${exit} is a named exit`)
    assert.equal((index.match(new RegExp(`${exit}\\(\\)`, 'g')) ?? []).length, 1, `${exit} has one call site`)
  }
  const code = (text: string): string =>
    text
      .split('\n')
      .filter((line) => !/^\s*(\*|\/\/|\/\*)/.test(line))
      .join('\n')
  assert.equal((code(index).match(/runStopReason\(\)/g) ?? []).length, 2, 'two reads: the run error branch and the published state')
  assert.equal((index.match(/recordRunStopReason\(reason\)/g) ?? []).length, 1, 'the real write names the recording exit')

  recordRunStopReason('user')
  assert.equal(runStopReason(), 'user')
  clearRunStopReasonAtRunStart()
  assert.equal(runStopReason(), undefined, 'a new run must not inherit the previous reason')
  recordRunStopReason('skill-removed')
  clearRunStopReasonForConversationSwitch()
  assert.equal(runStopReason(), undefined, 'a conversation switch must not carry the reason over')
  recordRunStopReason('skill-removed-requested')
  clearRunStopReasonWhenRemovalStopsNothing()
  assert.equal(runStopReason(), undefined, 'a removal that stops nothing must clear the stale reason')
})
