/**
 * @kind detection
 *
 * The orphan scan prints a list, and a list is only worth reading if an entry keeps its identity when the
 * code around it moves. Three things can quietly break that, and all three have already happened in this
 * repository's scripts:
 *
 *   constant fingerprint   reading only the opening `/**` line makes every entry look the same
 *   line dependence        hashing the line number turns a move into "removed + added"
 *   missing renumerator    two blocks in one file with the same words need a tie-breaker, and removing the
 *                          first of them has to give the survivor back its `#1`
 *
 * The tree also writes CRLF on disk while git stores LF, so the fixture is written both ways: a scan that
 * forgets to normalise would report different fingerprints for the same bytes on different machines.
 *
 * Fixtures, not the live tree: today every `#n` happens to be `#1` and no fingerprints collide, so a test
 * pointed at the repository would pass on a shape that carries none of the hard cases.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

const ROOT = resolve(process.env.ASTER_REPO_ROOT ?? process.cwd())
const SCRIPT = join(ROOT, 'scripts', 'comment-orphans.mjs')

type Entry = { file: string; line: number; nth: number; print: string }

const run = (root: string) => {
  const result = spawnSync(process.execPath, [SCRIPT, root], { encoding: 'utf8' })
  assert.equal(result.stderr, '', `scan wrote to stderr: ${result.stderr}`)
  const lines = result.stdout.replace(/\r\n/g, '\n').trimEnd().split('\n')
  const entries: Entry[] = []
  let total = -1
  let distinct = -1
  for (const line of lines) {
    if (line.startsWith('TOTAL ')) {
      total = Number(line.slice(6))
      continue
    }
    if (line.startsWith('DISTINCT ')) {
      distinct = Number(line.slice(9))
      continue
    }
    const match = /^(.*):(\d+)\t#(\d+)\t(.*)$/.exec(line)
    assert.ok(match, `unparseable line: ${line}`)
    entries.push({ file: match[1]!, line: Number(match[2]), nth: Number(match[3]), print: match[4]! })
  }
  return { entries, total, distinct, status: result.status }
}

const sandbox = (): string => {
  const dir = mkdtempSync(join(tmpdir(), 'orphans-'))
  mkdirSync(join(dir, 'src'), { recursive: true })
  return dir
}

const write = (root: string, name: string, body: string) => {
  writeFileSync(join(root, 'src', name), body, 'utf8')
}

// Two blocks with nothing between them: an orphan. The text is what survives a move.
const orphan = (text: string) => `/**\n * ${text}\n */\n`

test('entries stay distinguishable: the fingerprint is the block, not its delimiter', () => {
  const root = sandbox()
  try {
    write(root, 'a.ts', orphan('第一段失去主人的注释') + orphan('第二段完全不同的注释') + orphan('第三段又是别的话'))
    const { entries, total, distinct, status } = run(root)
    assert.equal(total, 2, 'only the first two blocks are followed by another block')
    assert.equal(entries.length, 2)
    // Reading just the `/**` line would make both of these "/**" and collapse DISTINCT to 1.
    assert.notEqual(entries[0]!.print, entries[1]!.print)
    assert.equal(distinct, 2)
    assert.equal(status, 1, 'a tree with orphans exits non-zero')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a pure move keeps every fingerprint and changes every line', () => {
  const root = sandbox()
  try {
    // Three adjacent blocks: the first two are orphans, the last one is followed by nothing.
    const body = orphan('这段注释失去了主人') + orphan('另一段也失去了主人') + orphan('第三段同样')
    write(root, 'a.ts', 'const before = 1\n' + body)
    const first = run(root)
    // Eight blank lines above the pair: both blocks move down together, neither stops being an orphan.
    write(root, 'a.ts', 'const before = 1\n' + '\n'.repeat(8) + body)
    const second = run(root)
    assert.equal(first.total, 2)
    assert.equal(second.total, 2)
    for (let i = 0; i < first.entries.length; i += 1) {
      assert.equal(second.entries[i]!.print, first.entries[i]!.print, `entry ${i} changed identity`)
      assert.equal(second.entries[i]!.nth, first.entries[i]!.nth)
      // Both assertions are needed: 'print unchanged' alone passes a constant implementation,
      // and 'line changed' alone passes one that hashes the line number.
      assert.equal(second.entries[i]!.line, first.entries[i]!.line + 8)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the same words in one file are numbered, and the survivor takes back #1', () => {
  const root = sandbox()
  try {
    write(root, 'a.ts', orphan('Bumped by every provider switch') + orphan('Bumped by every provider switch') + orphan('Bumped by every provider switch') + 'const tail = 1\n')
    const both = run(root)
    assert.equal(both.total, 2)
    assert.deepEqual(both.entries.map((entry) => entry.nth), [1, 2])
    assert.equal(both.entries[0]!.print, both.entries[1]!.print)
    assert.equal(both.distinct, 1)
    write(root, 'a.ts', orphan('Bumped by every provider switch') + orphan('Bumped by every provider switch') + 'const tail = 1\n')
    const one = run(root)
    assert.equal(one.total, 1)
    assert.equal(one.entries[0]!.nth, 1)
    assert.equal(one.distinct, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('CRLF on disk reads the same as LF', () => {
  const root = sandbox()
  try {
    write(root, 'lf.ts', orphan('行尾不同不该改变指纹') + orphan('第二段'))
    const lf = run(root)
    write(root, 'lf.ts', (orphan('行尾不同不该改变指纹') + orphan('第二段')).replace(/\n/g, '\r\n'))
    const crlf = run(root)
    assert.deepEqual(crlf.entries, lf.entries)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a file with a single trailing block is not reported', () => {
  const root = sandbox()
  try {
    write(root, 'a.ts', 'const a = 1\n')
    appendFileSync(join(root, 'src', 'a.ts'), orphan('这段注释放对了'), 'utf8')
    const { total, status } = run(root)
    assert.equal(total, 0, 'a block followed by code still owns something')
    assert.equal(status, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
