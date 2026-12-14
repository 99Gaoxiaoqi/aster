#!/usr/bin/env node
/**
 * Prove the dev-only panel scene setter is not in a normal build - and that the search can find it.
 *
 *   node scripts/check-fixture-absent.mjs            # build both ways, print both counts, exit 0/1
 *   node scripts/check-fixture-absent.mjs --no-build # only read what is in out/ already
 *
 * A single "0 hits" is not evidence: it is also what a typo, a wrong directory, or a minifier that
 * dropped the literal looks like. So the same search runs twice, on two builds:
 *
 *   normal build                     ASTER_PANEL_FIXTURE unset   expect 0 hits
 *   positive control                 ASTER_PANEL_FIXTURE=1       expect at least one hit
 *
 * The literal is not the identifier: a minifier may rename `__asterPanelFixture`, but the marker string
 * in the fixture's data survives. `tests/panel-fixture-guard.test.ts` keeps this file and the fixture
 * agreeing on which string that is.
 */
import { spawnSync } from 'node:child_process'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(ROOT, 'out')
const MARKER = 'PANEL-FIXTURE-4F1A'

const build = (fixture) => {
  const env = { ...process.env }
  if (fixture) env.ASTER_PANEL_FIXTURE = '1'
  else delete env.ASTER_PANEL_FIXTURE
  const result = spawnSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', ['run', 'build'], {
    cwd: ROOT,
    env,
    stdio: 'ignore',
    shell: process.platform === 'win32'
  })
  if (result.status !== 0) throw new Error(`build failed (exit ${result.status ?? result.signal})`)
}

/** Every file under out/, because the chunk's name is chosen by the bundler. */
const walk = (dir, acc = []) => {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) walk(full, acc)
    else acc.push(full)
  }
  return acc
}

const hits = () => {
  const files = walk(OUT).filter((file) => file.endsWith('.js') || file.endsWith('.html'))
  const found = []
  for (const file of files) {
    if (readFileSync(file, 'utf8').includes(MARKER)) found.push(path.relative(ROOT, file).replaceAll(path.sep, '/'))
  }
  return found
}

const main = () => {
  const noBuild = process.argv.includes('--no-build')
  if (!noBuild) {
    build(false)
    const normal = hits()
    build(true)
    const control = hits()
    console.log(`normal build:      ${normal.length} file(s) contain ${MARKER}${normal.length ? ` - ${normal.join(', ')}` : ''}`)
    console.log(`ASTER_PANEL_FIXTURE=1: ${control.length} file(s) contain ${MARKER}${control.length ? ` - ${control.join(', ')}` : ''}`)
    if (normal.length !== 0) {
      console.error('the fixture is in a normal build: the entry is not dev-only')
      process.exit(1)
    }
    if (control.length === 0) {
      console.error('the control build does not contain the marker: this search cannot find it, so "0" above means nothing')
      process.exit(1)
    }
    // Leave a normal build behind: a later step reading out/ must never see the fixture.
    build(false)
    const after = hits()
    console.log(`rebuilt without it: ${after.length} file(s) contain ${MARKER}`)
    if (after.length !== 0) process.exit(1)
    return
  }
  const found = hits()
  console.log(`${found.length} file(s) in out/ contain ${MARKER}${found.length ? ` - ${found.join(', ')}` : ''}`)
  if (found.length !== 0) process.exit(1)
}

main()
