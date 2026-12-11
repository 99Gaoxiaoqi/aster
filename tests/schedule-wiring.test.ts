/**
 * @kind detection
 *
 * The scheduled page's three hops: preload exposes `scheduled`, main serves the four channels, and the view
 * reads that member rather than casting a shape into the window.
 *
 * The break this closes: `schedule-view.tsx` asked `window.aster.scheduled` for a list, the preload had no such
 * key, and `invoke` was never reached - the page showed "read failed" by design, which is at least visible. The
 * cast was the reason nothing caught it: a shape asserted onto an absent member compiles.
 *
 * The store's own behaviour is pinned in `scheduled-store.test.ts`; this file only asks whether the pieces are
 * connected. Layer 3 (open settings, add a task, reopen the app and see it) still needs a window.
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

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

const CHANNELS = ['aster:scheduled:list', 'aster:scheduled:add', 'aster:scheduled:remove', 'aster:scheduled:set']

test('the contract declares all four scheduled channels', () => {
  const contract = read('src/shared/ipc.ts')
  for (const channel of CHANNELS) assert.ok(contract.includes(`'${channel}':`), `${channel} is not in the contract`)
})

test('the preload invokes every scheduled channel', () => {
  const preload = code(read('src/preload/index.ts'))
  for (const channel of CHANNELS) {
    assert.ok(preload.includes(`invoke('${channel}'`), `${channel} is not called by the preload`)
  }
})

test('main serves every scheduled channel', () => {
  const handlers = handlerCorpus()
  for (const channel of CHANNELS) {
    assert.ok(handlers.includes(`handle('${channel}'`), `${channel} has no handler`)
  }
  assert.match(code(read('src/main/index.ts')), /new ScheduledStore\(/, 'the handlers exist but no store is constructed')
})

test('the view reads window.aster.scheduled, with no cast standing in for the missing member', () => {
  const view = code(read('src/renderer/src/schedule-view.tsx'))
  assert.match(view, /window\.aster\.scheduled\.list\(/, 'the view does not call the real bridge')
  assert.match(view, /window\.aster\.scheduled\.add\(/, 'adding never reaches the main process')
  assert.match(view, /window\.aster\.scheduled\.remove\(/, 'removing never reaches the main process')
  assert.match(view, /window\.aster\.scheduled\.set\(/, 'enabling never reaches the main process')
  assert.doesNotMatch(
    view,
    /as unknown as \{ scheduled/,
    'a cast is back: it would compile over an absent member and reproduce the "read failed" page'
  )
})

test('the view treats a refused spec as a failure instead of reloading a list that did not change', () => {
  const view = code(read('src/renderer/src/schedule-view.tsx'))
  const added = /const added = await window\.aster\.scheduled\.add\([^)]*\)[\s\S]{0,200}/.exec(view)
  assert.ok(added !== null, 'the add call is gone')
  assert.match(added[0], /added === null/, 'a null answer is ignored, so the page would claim success')
  assert.match(added[0], /schedule\.addFailed/, 'a refused spec has no sentence to show')
})
