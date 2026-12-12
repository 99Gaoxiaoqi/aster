/**
 * @kind detection
 *
 * The pair-overlap tool answers a question people were answering from memory: do these two lanes touch
 * any of the same files, and can they merge?
 *
 * It gets its own fixtures instead of the real repository, because the cases that matter are the ones
 * the repository does not happen to contain tonight - two lanes with *different* bases, a pair that
 * really does share a file, a pair that conflicts. A tool verified only against "the two lanes we had"
 * is a tool verified against one lucky shape.
 *
 * The case the PM singled out is the different-bases one: with two bases, `git diff --name-only A B`
 * answers a different question ("which files differ between the tips") and folds in everything main did
 * in between. The test therefore measures both computations on the same fixture and requires them to
 * disagree - so the assertion has teeth rather than describing a coincidence.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

const ROOT = resolve(process.env.ASTER_REPO_ROOT ?? process.cwd())
const SCRIPT = join(ROOT, 'scripts', 'pair-overlap.mjs')

const git = (repo: string, ...args: string[]): string =>
  spawnSync('git', args, { cwd: repo, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).stdout.trim()

const commit = (repo: string, file: string, body: string, message: string): string => {
  mkdirSync(join(repo, file, '..'), { recursive: true })
  writeFileSync(join(repo, file), body, 'utf8')
  git(repo, 'add', '-A')
  git(repo, 'commit', '-q', '-m', message)
  return git(repo, 'rev-parse', 'HEAD')
}

const sandbox = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'pair-overlap-'))
  git(dir, 'init', '-q', '-b', 'main')
  git(dir, 'config', 'user.name', 't')
  git(dir, 'config', 'user.email', 't@t')
  return dir
}

const tool = (repo: string, a: string, b: string, ...flags: string[]) =>
  spawnSync(process.execPath, [SCRIPT, a, b, '--json', ...flags], { cwd: repo, encoding: 'utf8' })

test('two lanes that touch different files share nothing, and the tool says so with numbers', () => {
  const repo = sandbox()
  try {
    const base = commit(repo, 'shared.txt', 'base\n', 'base')
    git(repo, 'checkout', '-q', '-b', 'laneA', base)
    const a = commit(repo, 'a.txt', 'a\n', 'a')
    git(repo, 'checkout', '-q', '-b', 'laneB', base)
    const b = commit(repo, 'b.txt', 'b\n', 'b')
    const run = tool(repo, a, b)
    assert.equal(run.status, 0, run.stderr)
    const result = JSON.parse(run.stdout)
    assert.equal(result.base, base, 'the base must be the pair merge base')
    assert.deepEqual(result.aFiles, ['a.txt'])
    assert.deepEqual(result.bFiles, ['b.txt'])
    assert.equal(result.sharedCount, 0)
    assert.equal(result.conflict, false)
    assert.match(result.mergeTree ?? '', /^[0-9a-f]{40,64}$/, 'a budget tree oid is what the merger compares against')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('two lanes that touch the same file are named, and --require-clean refuses', () => {
  const repo = sandbox()
  try {
    const base = commit(repo, 'both.txt', 'base\n', 'base')
    git(repo, 'checkout', '-q', '-b', 'laneA', base)
    const a = commit(repo, 'both.txt', 'from a\n', 'a')
    git(repo, 'checkout', '-q', '-b', 'laneB', base)
    const b = commit(repo, 'both.txt', 'from b\n', 'b')
    const run = tool(repo, a, b)
    const result = JSON.parse(run.stdout)
    assert.deepEqual(result.shared, ['both.txt'], 'a shared file has to be listed, not just counted')
    // Editing the same line on both sides is also a conflict, and a conflict must not read as clean.
    assert.equal(result.conflict, true, 'the merge-tree refused, so the tool may not report a budget tree')

    const strict = tool(repo, a, b, '--require-clean')
    assert.equal(strict.status, 1, 'a shared file must fail the clean check rather than warn')
    assert.match(strict.stderr, /not clean/)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('with two different bases the file sets come from the merge base, not from a diff between tips', () => {
  const repo = sandbox()
  try {
    const base = commit(repo, 'shared.txt', 'base\n', 'base')
    // laneB starts from an older commit...
    git(repo, 'checkout', '-q', '-b', 'laneB', base)
    const b = commit(repo, 'b.txt', 'b\n', 'b')
    // ...while main moves on, touching a file laneB never sees.
    git(repo, 'checkout', '-q', 'main')
    const tip = commit(repo, 'z.txt', 'z\n', 'main advances')

    const run = tool(repo, tip, b)
    const result = JSON.parse(run.stdout)
    assert.equal(result.base, base, 'the merge base is the older commit, not either tip')
    assert.deepEqual(result.aFiles, ['z.txt'])
    assert.deepEqual(result.bFiles, ['b.txt'], 'laneB did not change z.txt; it simply never had it')
    assert.equal(result.sharedCount, 0)

    // What the wrong computation would have said, measured rather than asserted from memory:
    const naive = spawnSync('git', ['diff', '--name-only', tip, b], { cwd: repo, encoding: 'utf8' }).stdout.trim().split('\n').filter(Boolean).sort()
    assert.deepEqual(naive, ['b.txt', 'z.txt'], 'the two-dot diff lists both files - it is not an intersection')
    assert.ok(naive.includes('z.txt') && !result.bFiles.includes('z.txt'), `z.txt is main's advance, and laneB must not be charged with it`)
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('a revision that is not a commit is a named failure, not an empty answer', () => {
  const repo = sandbox()
  try {
    const only = commit(repo, 'x.txt', 'x\n', 'x')
    const missing = tool(repo, only, 'no-such-rev')
    assert.equal(missing.status, 2, 'an unknown revision must exit non-zero')
    assert.match(missing.stderr, /no-such-rev is not a commit/)
    // Silence is the failure mode this guards: an empty set reads exactly like "nothing in common".
    assert.equal(missing.stdout.trim(), '', 'nothing may be printed as if it were a result')
  } finally {
    rmSync(repo, { recursive: true, force: true })
  }
})

test('the script carries no sha of its own, so a run always describes the pair it was given', () => {
  const { readFileSync } = require('node:fs') as typeof import('node:fs')
  const source = readFileSync(SCRIPT, 'utf8')
  const literals = source.match(/\b[0-9a-f]{7,40}\b/g) ?? []
  // Short hex runs appear in prose ("state the two oids"); a 40-character literal would be a pinned tree.
  const pinned = literals.filter((value) => value.length === 40)
  assert.deepEqual(pinned, [], `the tool pins ${pinned.join(', ')} - the day a sha is hard-coded it reports the past`)
})
