/**
 * The rules that turn a handle into a tab, and nothing else.
 *
 * These five answers used to be methods on `BrowserManager`, where no test could reach them: the class
 * imports `electron` and `rg "new BrowserManager" src/ tests/` finds nothing, so every one of them ran in
 * production and none of them ran in the suite. Written before the move, not after, so that the assertions
 * describe the behaviour that was there rather than the behaviour the move produced.
 *
 * Each rule cites the line it came from in `e1785b4:src/main/browser-manager.ts` - the tree the move
 * started from. A line number means nothing in another tree, so the citation carries the method name and
 * the line's own text as well; the number is the part that is allowed to rot.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { codeOnly, effectiveLines } from './support/source-window.js'

import {
  processIdOf,
  tabIdOfProcess,
  tabIdOfWebContents,
  viewportOf,
  webContentsOf,
  type LookupRecord
} from '../src/main/tab-lookup.js'

type FakeRecordOptions = {
  readonly contentsId: number
  readonly destroyed?: boolean
  readonly bounds?: { width: number; height: number }
  readonly pid?: number
  readonly pidThrows?: boolean
}

/**
 * One record shaped like the part of a `TabRecord` this module reads.
 *
 * `reads` counts `getOSProcessId` calls so a test can tell "answered the right id" from "answered the right
 * id by asking every tab".
 */
const record = (id: number, options: FakeRecordOptions) => {
  const reads = { pid: 0 }
  return {
    reads,
    value: {
      id,
      view: {
        webContents: {
          id: options.contentsId,
          isDestroyed: () => options.destroyed ?? false,
          getOSProcessId: () => {
            reads.pid += 1
            if (options.pidThrows === true) throw new Error('the process is gone')
            return options.pid ?? 0
          }
        },
        getBounds: () => options.bounds ?? { width: 0, height: 0 }
      }
    }
  }
}

// The fake carries only the members these functions read; a real `WebContents` has 150 more, and naming
// them here would be a copy of the electron API that drifts. The cast is the test's, not the module's.
const recordsOf = (...entries: Array<ReturnType<typeof record>>): Map<number, LookupRecord> =>
  new Map(entries.map((entry) => [entry.value.id, entry.value as unknown as LookupRecord]))

test('the same webContents maps to its own tab id every time, and a stranger maps to nothing', () => {
  // tabIdOfWebContents - if (record.view.webContents.id === contentsId) return record.id (e1785b4:1268)
  // tabIdOfWebContents - 循环外 return null (e1785b4:1270)
  const records = recordsOf(record(1, { contentsId: 101 }), record(2, { contentsId: 202 }))
  assert.equal(tabIdOfWebContents(records, 101), 1)
  assert.equal(tabIdOfWebContents(records, 101), 1, 'the lookup must not depend on how many times it runs')
  assert.equal(tabIdOfWebContents(records, 202), 2)
  assert.equal(tabIdOfWebContents(records, 999), null, 'a webContents that is not ours answers null')
})

test('a destroyed view answers null for the id lookup, and does not shadow a live one', () => {
  // tabIdOfWebContents - if (record.view.webContents.isDestroyed()) continue (e1785b4:1267)
  const dead = record(1, { contentsId: 101, destroyed: true })
  const live = record(2, { contentsId: 101 })
  assert.equal(tabIdOfWebContents(recordsOf(dead), 101), null, 'a destroyed view still claimed its id')
  assert.equal(tabIdOfWebContents(recordsOf(dead, live), 101), 2, 'the destroyed record was answered instead of skipped')
})

test('viewportOf answers the view bounds, and null when there is no live tab', () => {
  // viewportOf - if (!record || record.view.webContents.isDestroyed()) return null (e1785b4:1321)
  // viewportOf - const bounds = record.view.getBounds(); { width, height } (e1785b4:1322-1323)
  const bounds = { width: 812, height: 503 }
  const records = recordsOf(record(1, { contentsId: 101, bounds }))
  assert.deepEqual(viewportOf(records, 1), { width: 812, height: 503 })
  assert.equal(viewportOf(records, 999), null, 'an unknown tab answered a viewport')
  assert.equal(viewportOf(recordsOf(record(2, { contentsId: 202, bounds, destroyed: true })), 2), null, 'a destroyed tab answered a viewport')
})

test('webContentsOf hands out the live contents, never a destroyed one', () => {
  // webContentsOf - 同一前置判断 (e1785b4:1328) · return record.view.webContents (e1785b4:1329)
  const live = record(1, { contentsId: 101 })
  const records = recordsOf(live)
  assert.equal(webContentsOf(records, 1), live.value.view.webContents)
  assert.equal(webContentsOf(records, 999), null)
  assert.equal(webContentsOf(recordsOf(record(3, { contentsId: 303, destroyed: true })), 3), null)
})

test('processIdOf gives up quietly when the process is gone, because the tab is still there', () => {
  // processIdOf - getOSProcessId() (e1785b4:1337) · catch { return null } (e1785b4:1338-1339)
  const alive = record(1, { contentsId: 101, pid: 4242 })
  assert.equal(processIdOf(recordsOf(alive), 1), 4242)
  assert.equal(processIdOf(recordsOf(alive), 999), null, 'an unknown tab answered a pid')
  const gone = record(2, { contentsId: 202, pidThrows: true })
  assert.equal(processIdOf(recordsOf(gone), 2), null, 'a throwing process answered a number instead of null')
  assert.equal(processIdOf(recordsOf(record(3, { contentsId: 303, pid: 1, destroyed: true })), 3), null, 'a destroyed tab answered a pid')
})

test('tabIdOfProcess names the tab whose process it is, and stops answering when the others are gone', () => {
  // tabIdOfProcess - if (this.processIdOf(record.id) === pid) return record.id (e1785b4:1346)
  const first = record(1, { contentsId: 101, pid: 500 })
  const second = record(2, { contentsId: 202, pid: 900 })
  const records = recordsOf(first, second)
  assert.equal(tabIdOfProcess(records, 500), 1)
  assert.equal(tabIdOfProcess(records, 900), 2)
  assert.equal(tabIdOfProcess(records, 1234), null, 'an unknown pid answered a tab')
  // A destroyed tab is not "ours" any more: the pid loop goes through processIdOf, which answers null for it.
  assert.equal(tabIdOfProcess(recordsOf(record(4, { contentsId: 404, pid: 500, destroyed: true })), 500), null)
})

/**
 * The five methods are still reachable from the class, and each one hands off to this module.
 *
 * A source assertion, because `BrowserManager` imports `electron` and cannot be constructed in this suite -
 * the alternative is no check at all. Without it the rules would be pinned in one file while the class grew
 * a second copy of them, or stopped calling the module entirely, and every test above would stay green.
 *
 * The body is read with its comments removed, and then as its exact effective lines. Two layers, because
 * "the text appeared in the window" has two ways to be true without the call running:
 *
 *     // return tabIdOfWebContents(this.tabs, contentsId)     a whole-line comment - `codeOnly` removes it
 *     return null
 *
 *     return null // return tabIdOfWebContents(this.tabs, contentsId)   a trailing comment - `codeOnly` keeps it
 *
 * Commenting the real line out while trying a temporary return value is the most ordinary half-finished state
 * there is, and the same edit produces both shapes. The second one cannot be stripped (a `//` inside
 * `'aster://newtab'` is in this tree), so this assertion stops asking "did the text appear" and asks for the
 * lines: a body that should be one hand-off has to be exactly the signature, the `return`, and the brace.
 * That only works because these five bodies are meant to be that short - a long body still needs `codeOnly`.
 */
const bodyOf = (source: string, signature: string): string => {
  const lines = source.split(/\r?\n/)
  const start = lines.findIndex((line) => line.trimStart().startsWith(signature))
  assert.ok(start >= 0, `missing signature: ${signature}`)
  let end = start + 1
  while (end < lines.length && lines[end] !== '  }') end += 1
  assert.ok(end < lines.length, `${signature} does not close on a line of its own, so its body cannot be bounded`)
  return codeOnly(lines.slice(start, end + 1).join('\n'))
}


test('each class lookup hands off to tab-lookup instead of keeping its own copy of the rule', () => {
  // #176 moved the map (and these five lookups) into TabStore. The rule is the same one, one file over:
  // the store must not re-implement what tab-lookup.ts already does, and the manager must not either.
  const root = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
  const store = readFileSync(join(root, 'src/main/tab-store.ts'), 'utf8')
  const handOffs: Array<[string, string]> = [
    ['tabIdOfWebContents(contentsId: number): number | null {', 'return tabIdOfWebContents(this, contentsId)'],
    ['viewportOf(id: number): { width: number; height: number } | null {', 'return viewportOf(this, id)'],
    ['webContents(id: number): WebContents | null {', 'return webContentsOf(this, id)'],
    ['processIdOf(id: number): number | null {', 'return processIdOf(this, id)'],
    ['tabIdOfProcess(pid: number): number | null {', 'return tabIdOfProcess(this, pid)']
  ]
  for (const [declaration, call] of handOffs) {
    assert.deepEqual(
      effectiveLines(bodyOf(store, declaration)),
      [declaration, call, '}'],
      `${declaration} is no longer exactly the hand-off to tab-lookup. Expected its whole body to be the \`return\` and the brace`
    )
  }
  // The manager keeps the same names for its callers and does nothing else in them.
  const manager = readFileSync(join(root, 'src/main/browser-manager.ts'), 'utf8')
  for (const [managerDeclaration, storeCall] of [
    ['tabIdOfWebContents(contentsId: number): number | null {', 'return this.tabs.tabIdOfWebContents(contentsId)'],
    ['viewportOf(id: number): { width: number; height: number } | null {', 'return this.tabs.viewportOf(id)'],
    ['webContentsOf(id: number): Electron.WebContents | null {', 'return this.tabs.webContents(id)'],
    ['processIdOf(id: number): number | null {', 'return this.tabs.processIdOf(id)'],
    ['tabIdOfProcess(pid: number): number | null {', 'return this.tabs.tabIdOfProcess(pid)']
  ] as Array<[string, string]>) {
    assert.deepEqual(effectiveLines(bodyOf(manager, managerDeclaration)), [managerDeclaration, storeCall, '}'])
  }
  // Positive controls: the capture's real work now lives in the store, and a method meant to stay put
  // still has its own body, so "everything delegates" is not the shape.
  assert.match(bodyOf(store, 'async capturePage(id: number, width: number)'), /capturePage\(\{ x: 0, y: 0/)
  assert.match(bodyOf(manager, 'assignGroup(contentsIds: readonly number[], groupId: string | null)'), /tab\.groupId = next/)
})
