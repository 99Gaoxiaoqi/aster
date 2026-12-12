/**
 * @kind detection
 *
 * The IPC assembly table: every family under `src/main/ipc/` is registered, and every assembly the
 * tree contains is one the composition root actually calls.
 *
 * Why this is not just "the suite still passes": a family that is exported but never registered has
 * no handler at runtime, and no other test notices - the family's own tests call `register*` directly.
 * #114's whole point is that a lane adds a family to an assembly instead of to `registerIpc()`, so the
 * table has to be checked as a table.
 *
 * Why this parses instead of matching text: the first version matched `\bassembleData\(`, which still
 * matches inside a comment and inside `if (false)`. Both shapes delete 36 channels and leave the guard
 * green - the same "a name appeared in the file" mistake as `ipc-wiring.test.ts`. So the answer must be
 * a *statement*: a direct `ExpressionStatement` whose expression is the call, in `registerIpc()`'s body
 * for assemblies and in the assembly's own body for families.
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'

import { parse } from '@babel/parser'

const read = (path: string): string => readFileSync(path, 'utf8')
const ASSEMBLY_DIR = 'src/main/ipc/assembly'
const FAMILY_DIR = 'src/main/ipc'

interface Call {
  name: string
}

/** Direct call statements in one function body, by function name; `null` when the function is absent. */
function directCalls(source: string, fnName: string): Call[] | null {
  const ast = parse(source, { sourceType: 'module', plugins: ['typescript'] })
  for (const entry of ast.program.body) {
    // `export function assembleX` wraps the declaration; the body is what matters.
    const node = entry.type === 'ExportNamedDeclaration' ? entry.declaration : entry
    if (node == null || node.type !== 'FunctionDeclaration' || node.id?.name !== fnName) continue
    const calls: Call[] = []
    for (const statement of node.body.body) {
      if (statement.type !== 'ExpressionStatement') continue
      const expression = statement.expression
      if (expression.type !== 'CallExpression') continue
      if (expression.callee.type !== 'Identifier') continue
      calls.push({ name: expression.callee.name })
    }
    return calls
  }
  return null
}

const assemblyFile = (call: string): string =>
  `${ASSEMBLY_DIR}/${call
    .replace(/^assemble/, '')
    .replace(/[A-Z]/g, (c, i) => (i === 0 ? c.toLowerCase() : `-${c.toLowerCase()}`))}.ts`

test('every IPC family under src/main/ipc is registered from the root or an assembly it calls', () => {
  const root = read('src/main/index.ts')
  const rootCalls = directCalls(root, 'registerIpc')
  assert.ok(rootCalls !== null, 'registerIpc() is gone - this check is stale, not passing')

  const wired = new Set(rootCalls.map((call) => call.name))
  for (const call of rootCalls) {
    if (!call.name.startsWith('assemble')) continue
    const file = assemblyFile(call.name)
    const assembly = read(file)
    const calls = directCalls(assembly, call.name)
    assert.ok(calls !== null, `${file} no longer defines ${call.name}() - this check is stale, not passing`)
    for (const inner of calls) wired.add(inner.name)
  }

  const missing: string[] = []
  for (const name of readdirSync(FAMILY_DIR).filter((entry) => entry.endsWith('.ts'))) {
    const source = read(`${FAMILY_DIR}/${name}`)
    for (const match of source.matchAll(/export function (register[A-Za-z]*Ipc)\s*\(/g)) {
      if (!wired.has(match[1])) missing.push(`${match[1]} (${name})`)
    }
  }
  assert.deepEqual(
    missing,
    [],
    `families with a register function nobody calls: ${missing.join(', ')} - a file nobody imports serves no channel`
  )
})

test('every assembly file under src/main/ipc/assembly is called by the composition root', () => {
  const rootCalls = directCalls(read('src/main/index.ts'), 'registerIpc')
  assert.ok(rootCalls !== null, 'registerIpc() is gone - this check is stale, not passing')
  const called = new Set(rootCalls.filter((call) => call.name.startsWith('assemble')).map((call) => call.name))
  const orphans = readdirSync(ASSEMBLY_DIR)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => `assemble${name
      .replace(/\.ts$/, '')
      .replace(/(^|-)([a-z])/g, (_m, _d, c: string) => c.toUpperCase())}`)
    .filter((call) => !called.has(call))
  assert.deepEqual(orphans, [], `assemblies nothing calls: ${orphans.join(', ')}`)
})
