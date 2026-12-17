/**
 * @kind regression
 *
 * lane-check reads the runner's combined summary line. Since the batched runner prints
 * `total from N file(s) in N batch(es): tests ...`, the parser must accept both that and the
 * older unbatched shape, while a suite that prints no combined line stays red.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import test from 'node:test'

const ROOT = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')

const write = (file: string, text: string): void => {
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, text, 'utf8')
}

const git = (cwd: string, args: string[]): void => {
  const result = spawnSync('git', args, { cwd, encoding: 'utf8' })
  assert.equal(result.status, 0, `${args.join(' ')}: ${result.stdout ?? ''}${result.stderr ?? ''}`)
}

const fixture = (base: string): string => {
  const repo = join(base, 'repo')
  mkdirSync(join(repo, 'src', 'main'), { recursive: true })
  write(
    join(repo, 'scripts', 'arch-gates.mjs'),
    `function logicLines(text) {
  return text.split('\\n').length
}
const GRANDFATHERED = new Map([
  ['main/index.ts', 1],
])
const ROOT_CEILING = 1
console.log('ok import cycles')
console.log('ok file sizes')
console.log('ok root ceiling')
console.log('ok banned calls')
`
  )
  write(join(repo, 'src', 'main', 'index.ts'), 'export const fixture = 1')
  write(join(repo, 'tests', 'browser-manager-segments.test.ts'), "const ANCHORS = 'alpha beta'\n")
  write(join(repo, 'scripts', 'segments.mjs'), "console.log('segments: up to date')\n")
  write(join(repo, 'scripts', 'gen-main-map.mjs'), "console.log('gen-main-map: up to date')\n")
  write(join(repo, 'scripts', 'cuts-check.mjs'), "console.log('cuts-check: pass')\n")
  write(
    join(repo, 'scripts', 'run-tests.mjs'),
    `const mode = process.env.ASTER_FAKE_SUITE_MODE
if (mode === 'batched') {
  console.log('# combined: total from 399 file(s) in 11 batch(es): tests 2780 / pass 2779 / fail 0 / skipped 1')
} else if (mode === 'legacy') {
  console.log('# combined: total from 12 file(s): tests 20 / pass 20 / fail 0 / skipped 0')
} else {
  console.log('# tests 1')
  console.log('# pass 1')
}
`
  )
  write(join(repo, 'node_modules', 'typescript', 'bin', 'tsc'), 'process.exit(0)\n')
  write(
    join(repo, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js'),
    `const fs = require('node:fs')
const path = require('node:path')
const out = process.argv[process.argv.indexOf('--outDir') + 1]
const files = [
  ['main', 'index.js'],
  ['main', 'agent.js'],
  ['preload', 'index.js'],
  ['renderer', 'index.html']
]
for (const [dir, name] of files) {
  fs.mkdirSync(path.join(out, dir), { recursive: true })
  fs.writeFileSync(path.join(out, dir, name), dir + '/' + name)
}
console.log('built')
`
  )
  git(repo, ['init'])
  git(repo, ['config', 'user.email', 'fixture@example.test'])
  git(repo, ['config', 'user.name', 'fixture'])
  git(repo, ['config', 'commit.gpgsign', 'false'])
  git(repo, ['add', '-A'])
  git(repo, ['commit', '-m', 'fixture'])
  return repo
}

const runLaneCheck = (repo: string, base: string, mode: string) => {
  const result = spawnSync(
    process.execPath,
    [join(ROOT, 'scripts', 'lane-check.mjs'), '--out', join(base, `out-${mode}`), '--concurrency', '3'],
    {
      cwd: repo,
      encoding: 'utf8',
      timeout: 30_000,
      env: {
        ...process.env,
        ASTER_REPO_ROOT: repo,
        ASTER_BENCH_LOCK: join(base, 'bench-owner.txt'),
        ASTER_BENCH_LOCK_NESTED: '',
        ASTER_FAKE_SUITE_MODE: mode
      }
    }
  )
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` }
}

test('lane-check accepts both the batched and legacy combined line formats and rejects its absence', () => {
  const base = mkdtempSync(join(tmpdir(), 'aster-lane-check-summary-'))
  try {
    const repo = fixture(base)
    const batched = runLaneCheck(repo, base, 'batched')
    assert.equal(batched.status, 0, batched.output)
    assert.match(batched.output, /399f 2780\/2779\/0\/1/)

    const legacy = runLaneCheck(repo, base, 'legacy')
    assert.equal(legacy.status, 0, legacy.output)
    assert.match(legacy.output, /12f 20\/20\/0\/0/)

    const missing = runLaneCheck(repo, base, 'none')
    assert.equal(missing.status, 1, missing.output)
    assert.match(missing.output, /RED no combined line/)
    assert.match(missing.output, /combined: missing/)
  } finally {
    rmSync(base, { recursive: true, force: true })
  }
})
