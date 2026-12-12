/**
 * @kind detection
 *
 * The IPC assembly table: every family under `src/main/ipc/` is registered, and every assembly the
 * tree contains is one the composition root actually calls.
 *
 * Why this is not just "the suite still passes": a family that is exported but never registered has
 * no handler at runtime, and no other test notices - the family's own tests call `register*` directly.
 * #114's whole point is that a lane adds a family to an assembly instead of to `registerIpc()`, so the
 * table has to be checked as a table. Deleting one `assembleX(...)` call must fail here by name.
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'

const read = (path: string): string => readFileSync(path, 'utf8').replace(/\r\n/g, '\n')

const ASSEMBLY_DIR = 'src/main/ipc/assembly'
const FAMILY_DIR = 'src/main/ipc'

/** The composition root plus every assembly it calls, concatenated. */
function wiredText(): { text: string; assemblies: string[] } {
  const root = read('src/main/index.ts')
  const parts = [root]
  const assemblies: string[] = []
  for (const match of root.matchAll(/assemble([A-Za-z]+)\(/g)) {
    const file = `${ASSEMBLY_DIR}/${match[1].replace(/[A-Z]/g, (c, i) => (i === 0 ? c.toLowerCase() : `-${c.toLowerCase()}`))}.ts`
    try {
      parts.push(read(file))
      assemblies.push(file)
    } catch {
      // A call with no file is caught by the "every assembly is called" test below only if the file
      // exists; a call to a missing module is a compile error, so there is nothing to assert here.
    }
  }
  return { text: parts.join('\n'), assemblies }
}

test('every IPC family under src/main/ipc is registered from the root or an assembly it calls', () => {
  const { text } = wiredText()
  const families = readdirSync(FAMILY_DIR).filter((name) => name.endsWith('.ts'))
  const missing: string[] = []
  for (const name of families) {
    const source = read(`${FAMILY_DIR}/${name}`)
    for (const match of source.matchAll(/export function (register[A-Za-z]*Ipc)\s*\(/g)) {
      const fn = match[1]
      if (!new RegExp(`\\b${fn}\\(`).test(text)) missing.push(`${fn} (${name})`)
    }
  }
  assert.deepEqual(
    missing,
    [],
    `families with a register function nobody calls: ${missing.join(', ')} - a file nobody imports serves no channel`
  )
})

test('every assembly file under src/main/ipc/assembly is called by the composition root', () => {
  const root = read('src/main/index.ts')
  const called = new Set(
    [...root.matchAll(/assemble([A-Za-z]+)\(/g)].map((match) =>
      match[1].replace(/[A-Z]/g, (c, i) => (i === 0 ? c.toLowerCase() : `-${c.toLowerCase()}`))
    )
  )
  const orphans = readdirSync(ASSEMBLY_DIR)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => name.replace(/\.ts$/, ''))
    .filter((name) => !called.has(name))
  assert.deepEqual(orphans, [], `assemblies nothing calls: ${orphans.join(', ')}`)
})
