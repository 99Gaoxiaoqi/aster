/**
 * @kind detection
 *
 * The IPC sender gate is only as strong as its coverage: one handler registered with
 * `ipcMain.handle` directly would skip the check, and one `handleIpc` call without an explicit role
 * list would silently admit whatever the wrapper's default happened to be. This file counts both
 * over `src/main`, so neither can come back unnoticed.
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { codeOnly } from './support/source-window.js'

const ROOT = process.env.ASTER_REPO_ROOT ?? ''
const GATE_FILE = 'src/main/ipc-handle.ts'
const ROLES = new Set(['shell', 'little', 'extension'])

const walk = (dir: string): string[] => {
  const absolute = path.join(ROOT, dir)
  return readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name)
    if (entry.isDirectory()) return walk(rel)
    return /\.ts$/.test(entry.name) ? [rel] : []
  })
}

const read = (rel: string): string => readFileSync(path.join(ROOT, rel), 'utf8')

test('direct ipcMain.handle appears only in the sender gate', () => {
  const direct: Array<[string, number]> = []
  for (const rel of walk('src/main')) {
    const count = (codeOnly(read(rel)).match(/ipcMain\.handle(?:Once)?\(/g) ?? []).length
    if (count > 0) direct.push([rel, count])
  }
  assert.deepEqual(
    direct,
    [[GATE_FILE, 1]],
    'a handler outside src/main/ipc-handle.ts calls ipcMain.handle directly and bypasses the sender check:\n  ' +
      direct.map(([rel, count]) => `${rel}: ${count}`).join('\n  ')
  )
})

test('every handleIpc call names its allowed senders explicitly', () => {
  let calls = 0
  for (const rel of walk('src/main')) {
    if (rel === GATE_FILE) continue
    const code = codeOnly(read(rel))
    const total = (code.match(/\bhandleIpc\(/g) ?? []).length
    if (total === 0) continue
    const matches = [
      ...code.matchAll(/\bhandleIpc\(\s*(?:'(?:[^'\\]|\\.)*'|"[^"]*"|[A-Za-z_$][\w$]*)\s*,\s*\[([^\]]*)\]/g)
    ]
    assert.equal(
      matches.length,
      total,
      `${rel}: ${total} handleIpc call(s) but only ${matches.length} carry an explicit role array as the second argument`
    )
    for (const match of matches) {
      const roles = [...(match[1] ?? '').matchAll(/'([^']+)'/g)].map((role) => role[1] ?? '')
      assert.ok(roles.length > 0, `${rel}: a handleIpc call passes an empty allowed-sender list`)
      for (const role of roles) {
        assert.ok(ROLES.has(role), `${rel}: unknown IPC sender role "${role}"`)
      }
    }
    calls += matches.length
  }
  assert.ok(calls >= 200, `the scan found ${calls} guarded handlers; if it stopped finding them this gate proves nothing`)
})

test('the wrapper checks the sender before it calls the handler, logs the refusal and throws', () => {
  const gate = codeOnly(read(GATE_FILE))
  assert.match(gate, /ipcMain\.handle\(channel,\s*guardIpcHandler\(channel,\s*allowed,\s*handler\)\)/, 'the wrapper no longer routes through guardIpcHandler')

  const sender = codeOnly(read('src/main/ipc-sender.ts'))
  const guard = sender.slice(sender.indexOf('export const guardIpcHandler'))
  assert.ok(guard.length > 0, 'guardIpcHandler is gone from ipc-sender.ts')
  const check = guard.indexOf('if (!isAllowedIpcSender(facts, allowed))')
  const warn = guard.indexOf('warn(', check)
  const raise = guard.indexOf('throw new Error(')
  const run = guard.indexOf('return handler(event, ...args)')
  assert.ok(check >= 0, 'guardIpcHandler does not call isAllowedIpcSender')
  assert.ok(warn > check, 'a refusal must log a line after the check fails')
  assert.ok(raise > warn, 'a refusal must throw after logging')
  assert.ok(run > raise, 'the handler must only run after the sender check passes')
})
