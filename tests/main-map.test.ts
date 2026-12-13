import assert from 'node:assert/strict'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

// The repository is handed to the tests by scripts/run-tests.mjs. Working it out from cwd would still
// point at *a* real directory when the run happens somewhere else, and then the map would be checked
// against the wrong tree and pass for it.
const ROOT = resolve(process.env.ASTER_REPO_ROOT ?? process.cwd())

const runGenerator = (args: string[], env = ROOT) =>
  spawnSync(process.execPath, ['scripts/gen-main-map.mjs', ...args], { cwd: env, encoding: 'utf8' })

// A minimal tree the generator can be pointed at, so the criteria about *changing* the tree can be
// exercised without touching `src/main`. Three files, one of them without a header comment.
const makeTree = () => {
  const root = mkdtempSync(join(tmpdir(), 'main-map-'))
  mkdirSync(join(root, 'src', 'main'), { recursive: true })
  writeFileSync(join(root, 'src', 'main', 'alpha.ts'), '/**\n * Alpha does the first thing.\n */\nexport const alpha = 1\n')
  writeFileSync(join(root, 'src', 'main', 'beta.ts'), '/** Beta does the second thing, across a wrapped\n * line so that joining is exercised. */\nexport const beta = 2\n')
  writeFileSync(join(root, 'src', 'main', 'gamma.ts'), 'export const gamma = 3\n')
  return root
}

const copyScript = (root: string) => {
  mkdirSync(join(root, 'scripts'), { recursive: true })
  writeFileSync(join(root, 'scripts', 'gen-main-map.mjs'), readFileSync(join(ROOT, 'scripts', 'gen-main-map.mjs')))
}

// Every read of a map goes through here. The generator writes LF, but `core.autocrlf=true` checks the
// committed file out as CRLF on Windows, so a raw `readFileSync` compared against generated text fails on
// a fresh clone while the same tree passes on the machine that generated it. That is a red that depends
// on how the file arrived, not on whether the map is right, so it is normalised at the read, once.
const readMap = (file: string): string => readFileSync(file, 'utf8').replace(/\r\n/g, '\n')

// P1: the map on disk is exactly what the generator produces. This is the assertion that carries the
// whole design - a hand-written map would pass every other test here.
test('the map on disk is what the generator writes', () => {
  const run = runGenerator(['--check'])
  assert.equal(run.status, 0, `src/main/MAP.md is out of date:\n${run.stdout}${run.stderr}`)
})

// P2: one changed character in the map is enough to fail. This is a test rather than an injection
// because the claim "a hand edit turns it red" is checkable here at almost no cost, and a claim that
// can be a test should not be a procedure somebody has to remember to perform.
test('one character edited by hand in the map fails the check', () => {
  const root = makeTree()
  copyScript(root)
  assert.equal(runGenerator([], root).status, 0, 'the generator should write the map')
  const target = join(root, 'src', 'main', 'MAP.md')
  const before = readFileSync(target, 'utf8')
  writeFileSync(target, before.replace('first thing', 'first thang'))
  const run = runGenerator(['--check'], root)
  assert.equal(run.status, 1, 'a hand-edited map was accepted')
  assert.match(run.stderr, /out of date at line \d+/, 'the failure should say where the two differ')
  rmSync(root, { recursive: true, force: true })
})

// P3: a new file that nobody regenerated for fails. The map's value is that it cannot silently omit a
// file, so the test adds one and asks again without regenerating.
test('a new source file fails the check until the map is regenerated', () => {
  const root = makeTree()
  copyScript(root)
  assert.equal(runGenerator([], root).status, 0)
  writeFileSync(join(root, 'src', 'main', 'delta.ts'), '/**\n * Delta arrived after the map was written.\n */\nexport const delta = 4\n')
  const stale = runGenerator(['--check'], root)
  assert.equal(stale.status, 1, 'a file that is missing from the map did not fail the check')
  assert.equal(runGenerator([], root).status, 0)
  assert.equal(runGenerator(['--check'], root).status, 0, 'regenerating should settle it')
  rmSync(root, { recursive: true, force: true })
})

// P4: the files nobody has explained are counted and named. The list is the reason to have a map at all:
// it makes "some of these files are unexplained" a number.
test('files without a header comment are named and counted', () => {
  const root = makeTree()
  copyScript(root)
  assert.equal(runGenerator([], root).status, 0)
  const map = readMap(join(root, 'src', 'main', 'MAP.md'))
  assert.match(map, /^## Files with no header comment \(1\)$/m, 'the count of unexplained files is wrong')
  assert.match(map, /^- `gamma\.ts`$/m, 'the file without a header is not named in the list')
  assert.match(map, /- `gamma\.ts` - _\(no header comment\)_/, 'the map does not mark the file where it is listed')
  // And the file with a header is not in that list.
  assert.doesNotMatch(map.split('## Files with no header comment')[1], /alpha\.ts/, 'a documented file was listed as unexplained')
  rmSync(root, { recursive: true, force: true })
})

// A wrapped header comment is joined to its first sentence end. Taking the first physical line instead
// gave 50 of 280 files a fragment that ended mid-clause.
test('a wrapped header comment gives a whole first sentence', () => {
  const root = makeTree()
  copyScript(root)
  assert.equal(runGenerator([], root).status, 0)
  const map = readMap(join(root, 'src', 'main', 'MAP.md'))
  assert.match(map, /- `beta\.ts` - Beta does the second thing, across a wrapped line so that joining is exercised\./)
  rmSync(root, { recursive: true, force: true })
})

// Determinism: `--check` compares bytes, so anything that varies between runs makes every run a false
// failure. Two runs in a row, and the file must contain LF only - the repository checks out CRLF, and a
// generator that follows the platform writes a map nobody else can regenerate.
test('generating twice produces the same bytes, with LF endings', () => {
  const root = makeTree()
  copyScript(root)
  assert.equal(runGenerator([], root).status, 0)
  const first = readFileSync(join(root, 'src', 'main', 'MAP.md'))
  assert.equal(runGenerator([], root).status, 0)
  const second = readFileSync(join(root, 'src', 'main', 'MAP.md'))
  assert.deepEqual(first, second, 'two runs produced different bytes')
  assert.ok(!first.includes(0x0d), 'the generated map contains CR; it must be LF whatever the platform is')
  rmSync(root, { recursive: true, force: true })
})

// P1-b: every `.ts` is in the map or in the exclusion list, and the equation can be checked. Counted
// independently of the generator: this walks the tree itself, so a generator that skipped a directory
// without saying so would still be caught.
test('every .ts under src/main appears exactly once in the map', () => {
  const main = join(ROOT, 'src', 'main')
  const walked: string[] = []
  const walk = (dir: string, prefix: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      if (entry.isSymbolicLink()) continue
      if (entry.isDirectory()) walk(full, prefix === '' ? entry.name : `${prefix}/${entry.name}`)
      else if (entry.name.endsWith('.ts')) walked.push(prefix === '' ? entry.name : `${prefix}/${entry.name}`)
    }
  }
  walk(main, '')

  const map = readMap(join(main, 'MAP.md'))
  // Rebuild each documented path from its section heading, so that two files with the same basename in
  // different directories cannot satisfy each other's entry.
  const documented: string[] = []
  let section = ''
  for (const line of map.split('\n')) {
    const heading = /^## `src\/main\/(.*?)`$/.exec(line)
    if (heading) {
      section = heading[1]
      continue
    }
    if (line.startsWith('## ')) section = ''
    const entry = /^- `([^`]+)` - /.exec(line)
    if (entry) documented.push(section === '' ? entry[1] : `${section}${entry[1]}`)
  }

  assert.deepEqual(documented.sort(), walked.sort(), 'the map and the tree disagree about which files exist')
  assert.equal(new Set(documented).size, documented.length, 'a file is documented twice')
})

// The walker must not follow a reparse point. This repository has junctions - one of them deleted the
// main checkout's `node_modules` on 2026-12-08 when a worktree removal walked through it - so a walker
// that followed one would describe a tree it was not asked about.
test('a junction is named as excluded, not followed', () => {
  const root = makeTree()
  copyScript(root)
  const outside = mkdtempSync(join(tmpdir(), 'main-map-outside-'))
  writeFileSync(join(outside, 'not-ours.ts'), '/**\n * Not part of this tree.\n */\n')
  try {
    symlinkSync(outside, join(root, 'src', 'main', 'linked'), 'junction')
  } catch {
    // Creating a link can need privileges on some setups; the assertion below is what matters and there
    // is nothing to prove when the tree could not be built.
    rmSync(root, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
    return
  }
  assert.equal(runGenerator([], root).status, 0)
  const map = readMap(join(root, 'src', 'main', 'MAP.md'))
  assert.doesNotMatch(map, /not-ours/, 'the walker followed a junction out of the tree')
  assert.match(map, /^- `src\/main\/linked` - symlink or junction \(not followed\)$/m, 'the junction is not named in the exclusion list')
  rmSync(root, { recursive: true, force: true })
  rmSync(outside, { recursive: true, force: true })
})
