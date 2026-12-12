/**
 * @kind detection
 *
 * Imported history reaches the history list and only the history list.
 *
 * The break this closes: the import wizard appended visits to `history-imported.jsonl`, the store never read
 * that file, and the import therefore reported success while the page showed nothing new. The merge that fixes
 * it already existed and was tested in isolation - nothing called it.
 *
 * Two properties are asserted together because they pull in opposite directions:
 *
 *   1. the list path reads the imported file (or the feature is still invisible), and
 *   2. the address-bar path does not (or a display merge, which keeps one row per url, degrades the frequency
 *      ranking to time-only).
 *
 * What this cannot see: whether the page actually draws the rows. That is layer-3 evidence and needs a window.
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { mergeHistoryRows } from '../src/main/history-import.js'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8')
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')

/** Every file that may register a handler: the root plus one file per family under `src/main/ipc/`. */
const handlerCorpus = (): string => {
  const files = [read('src/main/index.ts')]
  for (const name of readdirSync(path.join(REPO_ROOT, 'src/main/ipc'))) {
    if (name.endsWith('.ts')) files.push(read(`src/main/ipc/${name}`))
  }
  return code(files.join('\n'))
}

test('a merged row keeps the origin of the visit, and an imported-only row says it has no id', () => {
  const own = [
    { id: 'own-newer', url: 'https://own.example/', title: 'own', visitedAt: 2_000 },
    { id: 'own-older', url: 'https://gone.example/', title: 'old', visitedAt: 500 }
  ]
  const imported = [
    { url: 'https://imported.example/', title: 'imported', visitedAt: 1_500 },
    { url: 'https://own.example/', title: 'own older copy', visitedAt: 1_000 }
  ]

  const rows = mergeHistoryRows(own, imported, { limit: 10 })
  assert.deepEqual(
    rows.map((row) => row.url),
    ['https://own.example/', 'https://imported.example/', 'https://gone.example/']
  )
  assert.equal(rows[0]?.id, 'own-newer', 'the newer own visit is the row, and it keeps the id that can delete it')
  assert.equal(rows[1]?.id, null, 'an imported-only visit has no id: a synthetic one would promise a deletion that cannot happen')
  assert.equal(rows[2]?.id, 'own-older')
})

test('the query filters imported rows too, before the limit truncates', () => {
  // The non-matching row is newer, so a limit applied before the filter would return it and hide the match.
  const imported = [
    { url: 'https://b.example/', title: 'beta', visitedAt: 300 },
    { url: 'https://a.example/', title: 'alpha', visitedAt: 100 }
  ]
  const rows = mergeHistoryRows([], imported, { query: 'ALPHA', limit: 1 })
  assert.equal(rows.length, 1, 'the limit applies to matching rows, not to the file before filtering')
  assert.equal(rows[0]?.title, 'alpha')
})

test('the list handler reads the imported file, and the page draws the same rows', () => {
  const main = handlerCorpus()
  const handler = /ipcMain\.handle\(\s*'aster:history:list'[\s\S]*?\n\s*\}\)/.exec(main)
  assert.ok(handler !== null, "the aster:history:list handler is missing from src/main/index.ts")
  assert.match(handler[0], /historyListRows\(/, 'the list handler does not go through the display merge')
  // #116: the page moved to protocol/pages/history.ts; the merge call moved with it.
  assert.match(
    code(read('src/main/protocol/pages/history.ts')),
    /const display = deps\.historyListRows\(/,
    'the aster://history page does not draw the merged rows, so an import would remain invisible there'
  )
})

test('the address bar keeps the raw store: the display merge must not reach suggest', () => {
  const main = handlerCorpus()
  const handler = /ipcMain\.handle\(\s*'aster:history:suggest'[\s\S]*?\n\s*\}\)/.exec(main)
  assert.ok(handler !== null, "the aster:history:suggest handler is missing from src/main/index.ts")
  assert.match(handler[0], /\.history\.suggest\(/, 'suggest no longer reads the raw store')
  assert.doesNotMatch(
    handler[0],
    /mergeHistoryRows|historyListRows|loadImportedHistory/,
    'the address bar now reads the display merge: every url would count once and the frequency ranking would silently flatten'
  )
})

test('the channel is declared, exposed by the preload, and served by main', () => {
  assert.match(read('src/shared/ipc.ts'), /'aster:history:list':/, 'the contract does not declare aster:history:list')
  assert.match(read('src/preload/index.ts'), /invoke\('aster:history:list'/, 'the preload does not expose the history list')
  assert.match(handlerCorpus(), /handle\('aster:history:list'/, 'nothing serves aster:history:list')
})
