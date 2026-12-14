/**
 * @kind detection
 *
 * The panel scene setter is dev-only. "Dev-only" here means the entry is not in a normal build at all,
 * not that a runtime flag guards it - so the things worth pinning are the three ways it could stop being
 * true without anyone rebuilding:
 *
 *   1. the define flips to a constant `true` (then every build ships the fixture);
 *   2. a second file imports the fixture outside the guarded branch (then the chunk is emitted everywhere);
 *   3. the absence check starts searching for a string the fixture no longer contains (then it always
 *      prints "0 hits" and always passes - the shape this repo has already been bitten by twice).
 *
 * None of these can be caught by `tsc`: each one compiles.
 */
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { codeOnly } from './support/source-window.js'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8')

const walk = (dir: string, acc: string[] = []): string[] => {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) {
      if (entry !== 'node_modules' && entry !== 'out' && entry !== '.git') walk(full, acc)
    } else if (/\.(ts|tsx|mts|mjs)$/.test(entry)) acc.push(full)
  }
  return acc
}

test('the fixture constant is an environment check, not a constant', () => {
  const config = codeOnly(read('electron.vite.config.ts'))
  assert.match(
    config,
    /__ASTER_PANEL_FIXTURE__:\s*JSON\.stringify\(process\.env\.ASTER_PANEL_FIXTURE === '1'\)/,
    'the define must stay `ASTER_PANEL_FIXTURE === "1"`: a literal true ships the fixture in every build'
  )
})

test('the only import of the fixture sits inside the guarded branch', () => {
  const files = walk(path.join(REPO_ROOT, 'src')).concat(walk(path.join(REPO_ROOT, 'scripts')))
  const importers: Array<{ file: string; source: string }> = []
  for (const file of files) {
    const source = codeOnly(readFileSync(file, 'utf8'))
    if (/dev\/panel-fixture|panel-fixture['"]/.test(source) && !file.endsWith(path.join('dev', 'panel-fixture.ts'))) {
      importers.push({ file: path.relative(REPO_ROOT, file).replaceAll(path.sep, '/'), source })
    }
  }
  assert.equal(importers.length, 1, `exactly one file may reference the fixture, found ${importers.map((entry) => entry.file).join(', ')}`)
  const [{ file, source }] = importers
  assert.equal(file, 'src/renderer/src/main.tsx', `the fixture is imported from ${file}`)
  assert.match(
    source,
    /if \(__ASTER_PANEL_FIXTURE__\) void import\('\.\/dev\/panel-fixture'\)/,
    'the import must be the guarded dynamic one: a static import emits the chunk in every build'
  )
})

test('the absence check searches for a string the fixture still contains', () => {
  const fixture = read('src/renderer/src/dev/panel-fixture.ts')
  const declared = /PANEL_FIXTURE_MARKER = '([^']+)'/.exec(fixture)?.[1]
  assert.ok(declared !== undefined, 'the fixture no longer declares PANEL_FIXTURE_MARKER')
  const script = read('scripts/check-fixture-absent.mjs')
  const searched = /const MARKER = '([^']+)'/.exec(script)?.[1]
  assert.equal(
    searched,
    declared,
    'check-fixture-absent.mjs searches for a different string than the fixture contains: its "0 hits" would be unconditional'
  )
  assert.ok(fixture.includes(declared), 'the marker must appear in the fixture data, not only in its declaration')
})
