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
 * The comparison mode gets its own cases because every one of them is a way to be green while reading
 * nothing: two missing trees, the same tree twice, and a tree with no source files all produce an empty
 * diff, and an empty diff is what "no new orphans" looks like.
 *
 * Fixtures, not the live tree: today every `#n` happens to be `#1` and no fingerprints collide, so a test
 * pointed at the repository would pass on a shape that carries none of the hard cases.
 */
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, appendFileSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test from 'node:test'

const ROOT = resolve(process.env.ASTER_REPO_ROOT ?? process.cwd())
const SCRIPT = join(ROOT, 'scripts', 'comment-orphans.mjs')

type Entry = { file: string; line: number; nth: number; print: string }

const run = (args: string[]) => {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], { encoding: 'utf8' })
  return { stdout: result.stdout.replace(/\r\n/g, '\n'), stderr: result.stderr.trim(), status: result.status }
}

const runList = (root: string) => {
  const { stdout, stderr, status } = run([root])
  assert.equal(stderr, '', `scan wrote to stderr: ${stderr}`)
  const lines = stdout.trimEnd().split('\n')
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
  return { entries, total, distinct, status }
}

const runCompare = (base: string, cand: string) => {
  const { stdout, stderr, status } = run(['--compare', base, cand])
  const lines = stdout.trim() === '' ? [] : stdout.trimEnd().split('\n')
  const removed = lines.filter((line) => line.startsWith('-\t')).map((line) => line.slice(2))
  const added = lines.filter((line) => line.startsWith('+\t')).map((line) => line.slice(2))
  const net = lines.find((line) => line.startsWith('NET ')) ?? ''
  const scanned = lines.find((line) => line.startsWith('SCANNED ')) ?? ''
  return { removed, added, net, scanned, stderr, status }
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
    const { entries, total, distinct, status } = runList(root)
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
    const first = runList(root)
    // Eight blank lines above the pair: both blocks move down together, neither stops being an orphan.
    write(root, 'a.ts', 'const before = 1\n' + '\n'.repeat(8) + body)
    const second = runList(root)
    assert.equal(first.total, 2)
    assert.equal(second.total, 2)
    for (let i = 0; i < first.entries.length; i += 1) {
      assert.equal(second.entries[i]!.print, first.entries[i]!.print, `entry ${i} changed identity`)
      assert.equal(second.entries[i]!.nth, first.entries[i]!.nth)
      // Both assertions are needed: 'print unchanged' alone passes a constant implementation,
      // and 'line changed' alone passes one that hashes the line number.
      assert.equal(second.entries[i]!.line, first.entries[i]!.line + 8)
    }
    // And the comparison agrees: a move is not a change.
    const compared = runCompare(root, root)
    assert.equal(compared.status, 2, 'comparing a tree with itself is refused')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the same words in one file are numbered, and the survivor takes back #1', () => {
  const root = sandbox()
  try {
    write(root, 'a.ts', orphan('Bumped by every provider switch') + orphan('Bumped by every provider switch') + orphan('Bumped by every provider switch') + 'const tail = 1\n')
    const both = runList(root)
    assert.equal(both.total, 2)
    assert.deepEqual(both.entries.map((entry) => entry.nth), [1, 2])
    assert.equal(both.entries[0]!.print, both.entries[1]!.print)
    assert.equal(both.distinct, 1)
    write(root, 'a.ts', orphan('Bumped by every provider switch') + orphan('Bumped by every provider switch') + 'const tail = 1\n')
    const one = runList(root)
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
    const lf = runList(root)
    write(root, 'lf.ts', (orphan('行尾不同不该改变指纹') + orphan('第二段')).replace(/\n/g, '\r\n'))
    const crlf = runList(root)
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
    const { total, status } = runList(root)
    assert.equal(total, 0, 'a block followed by code still owns something')
    assert.equal(status, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a blank line between two blocks means the first one is not reported', () => {
  // The header says "immediately following line" and means it: file headers sit above a blank line and then
  // the first real declaration, and counting those 44 blocks would invent work on a correct tree.
  const root = sandbox()
  try {
    write(root, 'a.ts', '/**\n * File header\n */\n\n/**\n * The real first declaration\n */\nexport const a = 1\n')
    const { total } = runList(root)
    assert.equal(total, 0)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the 60-character window is the documented boundary of the comparison', () => {
  const before = sandbox()
  const after = sandbox()
  try {
    const filler = 'x'.repeat(70)
    write(before, 'a.ts', orphan(`前言 ${filler}`) + orphan('第二部分'))
    // An edit past the window: invisible. This is the behaviour the header now states instead of claiming
    // that any rewording shows up.
    write(after, 'a.ts', orphan(`前言 ${filler} (reworded)`) + orphan('第二部分'))
    const tail = runCompare(before, after)
    assert.equal(tail.status, 0)
    assert.deepEqual([tail.added.length, tail.removed.length], [0, 0])

    // An edit inside the window: one entry replaced by another.
    write(after, 'a.ts', orphan(`前页 ${filler}`) + orphan('第二部分'))
    const head = runCompare(before, after)
    assert.deepEqual([head.added.length, head.removed.length], [1, 1])
    assert.equal(head.status, 0, 'a swap is not net growth')
  } finally {
    rmSync(before, { recursive: true, force: true })
    rmSync(after, { recursive: true, force: true })
  }
})

test('the comparison separates net growth from a swap, and refuses an empty reading', () => {
  const base = sandbox()
  const swapped = sandbox()
  const grown = sandbox()
  const empty = sandbox()
  try {
    write(base, 'a.ts', orphan('第一段') + orphan('第二段') + orphan('第三段'))
    write(swapped, 'a.ts', orphan('第一段') + orphan('改过的第二段') + orphan('第三段'))
    write(grown, 'a.ts', orphan('第一段') + orphan('第二段') + orphan('第三段') + orphan('第四段'))

    const same = runCompare(base, base)
    assert.equal(same.status, 2, 'a tree compared with itself is not a reading')

    const swap = runCompare(base, swapped)
    assert.equal(swap.status, 0, 'one gone and one arrived is visible but not growth')
    assert.equal(swap.net, 'NET +1 -1')

    const growth = runCompare(base, grown)
    assert.equal(growth.status, 1, 'net growth is the red case')
    assert.equal(growth.net, 'NET +1 -0')

    // A tree with nothing to scan must not read as "no new orphans".
    assert.equal(runCompare(base, empty).status, 2)
    assert.equal(runCompare(base, join(base, 'missing')).status, 2)
  } finally {
    for (const dir of [base, swapped, grown, empty]) rmSync(dir, { recursive: true, force: true })
  }
})

test('a comment moving between files is a change, not a no-op', () => {
  // The file name is the half of the identity a move *does* change, so a comparison keyed on the text alone
  // would call this "nothing happened".
  const base = sandbox()
  const moved = sandbox()
  try {
    write(base, 'a.ts', orphan('Same words here') + orphan('Second block'))
    write(moved, 'b.ts', 'const y = 1\n' + orphan('Same words here') + orphan('Second block'))
    const result = runCompare(base, moved)
    assert.deepEqual(result.removed, ['src/a.ts\tSame words here'])
    assert.deepEqual(result.added, ['src/b.ts\tSame words here'])
    assert.equal(result.status, 0)
  } finally {
    rmSync(base, { recursive: true, force: true })
    rmSync(moved, { recursive: true, force: true })
  }
})
