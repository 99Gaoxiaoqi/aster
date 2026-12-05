/**
 * @kind regression
 *
 * `child.kill()` on Windows ends the `cmd.exe` shim, not the CLI it launched, and a stopped turn could
 * leave a process holding the pipe - so `close` never fired and Stop looked hung. The tree kill is
 * the fix; this test proves it on the real platform and pins the Windows command it uses.
 */
import assert from 'node:assert/strict'
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { terminateProcessTree } from '../src/agent/engines/cli'

const spawnParentWithChild = (directory: string): ChildProcess => {
  const script = join(directory, 'parent.js')
  const pids = join(directory, 'pids.json')
  writeFileSync(
    script,
    [
      "const {spawn}=require('child_process')",
      `const child=spawn(${JSON.stringify(process.execPath)},['-e','setInterval(()=>{},1000)'],{stdio:'ignore'})`,
      `require('fs').writeFileSync(${JSON.stringify(pids)},JSON.stringify({parent:process.pid,child:child.pid}))`,
      'setInterval(()=>{},1000)'
    ].join('\n')
  )
  return spawn(process.execPath, [script], {
    stdio: 'ignore',
    detached: process.platform !== 'win32'
  })
}

const readPids = async (path: string): Promise<{ parent: number; child: number }> => {
  for (;;) {
    if (existsSync(path)) {
      try {
        const parsed = JSON.parse(readFileSync(path, 'utf8')) as { parent?: unknown; child?: unknown }
        if (typeof parsed.parent === 'number' && typeof parsed.child === 'number') {
          return { parent: parsed.parent, child: parsed.child }
        }
      } catch {
        // The parent creates the file before its contents are flushed; the next tick reads it whole.
      }
    }
    const tick = Promise.withResolvers<void>()
    setImmediate(tick.resolve)
    await tick.promise
  }
}

const isAlive = (pid: number): boolean => {
  try {
    process.kill(pid, 0)
    return true
  } catch {
    return false
  }
}

test('the Windows kill is a tree kill, not a handle kill', () => {
  const calls: string[][] = []
  terminateProcessTree(
    { pid: 1234, kill: () => true } as unknown as ChildProcess,
    'win32',
    (command, args) => calls.push([command, ...args])
  )
  assert.deepEqual(calls, [['taskkill', '/pid', '1234', '/T', '/F']])
})

test('a stopped turn ends the grandchild too', async () => {
  const directory = mkdtempSync(join(os.tmpdir(), 'aster-tree-'))
  const parent = spawnParentWithChild(directory)
  try {
    const pids = await readPids(join(directory, 'pids.json'))
    // The child exists only inside this process tree; killing the parent must be what removes it.
    assert.equal(isAlive(pids.child), true)
    terminateProcessTree(parent, process.platform)
    const closed = Promise.withResolvers<void>()
    parent.once('close', () => closed.resolve())
    await closed.promise
    // taskkill runs asynchronously on Windows; polling for the platform to reap the process is the
    // integration part of this test, and deliberately short.
    for (let attempt = 0; attempt < 60 && isAlive(pids.child); attempt += 1) {
      await new Promise<void>((resolve) => setTimeout(resolve, 50))
    }
    assert.equal(isAlive(pids.child), false, 'the CLI descendant is gone, not orphaned')
  } finally {
    try {
      parent.kill()
    } catch {
      // Already gone.
    }
    rmSync(directory, { recursive: true, force: true })
  }
})
