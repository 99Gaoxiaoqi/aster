/**
 * @kind regression
 *
 * #198 merged three writers of one rule into `skillFileText`. Two things have to stay true, and neither is
 * visible from a passing suite alone:
 *
 * 1. **No byte changed.** The agent used to write in place and append a newline, main's store did the same,
 *    and the learner wrote verbatim. The 88 name × content pairs below go through the new path and are
 *    compared with the rule the old paths implemented - the design ran the same table before this cut.
 * 2. **The rule lives in one file.** If a later edit re-inlines it, the merge quietly undoes itself, so this
 *    file counts the files that contain it.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { writeSkillFile } from '../src/agent/site-learning'
import { skillFileText, skillId } from '../src/main/skill-path'

const ROOT = process.env.ASTER_REPO_ROOT ?? ''
if (ROOT === '') throw new Error('the test runner must pass ASTER_REPO_ROOT')

const names = ['weekly', 'weekly.md', 'hello world', '中文 技能', 'a/b', 'x', 'with.dot', 'UPPER']

const contents = [
  '',
  '\n',
  'body',
  'body\n',
  'body\n\n',
  '  ',
  '\r\n',
  'line one\r\nline two',
  '# 标题 😀\n',
  'tab\tseparated\u0007control',
  'x'.repeat(5_000)
]

/** The rule `saveSkillFile` and `SkillsStore.save` each carried before this cut. */
const oldRuleBytes = (content: string): Buffer =>
  Buffer.from(content.endsWith('\n') ? content : `${content}\n`, 'utf8')

const withTempDir = async (run: (directory: string) => Promise<void>): Promise<void> => {
  const directory = mkdtempSync(path.join(tmpdir(), 'skill-text-'))
  try {
    await run(directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

test('skillFileText adds exactly one final newline, and leaves one that is already there alone', () => {
  assert.equal(skillFileText('body'), 'body\n', 'a file that ends mid-line gets the newline')
  assert.equal(skillFileText('body\n'), 'body\n', 'one is enough')
  assert.equal(skillFileText('body\n\n'), 'body\n\n', 'a deliberate blank line at the end is content, not padding')
  assert.equal(skillFileText(''), '\n', 'an empty file is a single newline, as both old writers made it')
  assert.equal(skillFileText('body\r\n'), 'body\r\n', 'CRLF already ends with a newline')
})

test('88 name × content pairs land byte-for-byte as the old rule wrote them', async () => {
  let pairs = 0
  for (const name of names) {
    const id = skillId(name)
    for (const content of contents) {
      await withTempDir(async (directory) => {
        await writeSkillFile(directory, id, skillFileText(content))
        const file = path.join(directory, id, 'SKILL.md')
        const written = readFileSync(file)
        assert.equal(
          Buffer.compare(written, oldRuleBytes(content)),
          0,
          `bytes differ for name ${JSON.stringify(name)} / content ${JSON.stringify(content.slice(0, 20))}`
        )
        // The atomic write is the other half of #198: nothing may be left beside the file it renamed into place.
        assert.deepEqual(readdirSync(path.dirname(file)), ['SKILL.md'], 'no .tmp file survives the write')
        assert.ok(statSync(file).size > 0, 'the file is there and not empty')
      })
      pairs += 1
    }
  }
  assert.equal(pairs, 88, 'the table is 8 names × 11 contents; a missing row would pass silently')
})

const sourceFiles = (directory: string): string[] =>
  readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(directory, entry.name)
    if (entry.isDirectory()) return sourceFiles(full)
    return entry.isFile() && entry.name.endsWith('.ts') ? [full] : []
  })

test('the final-newline rule is written in one file, and that file is its home', () => {
  const hits = sourceFiles(path.join(ROOT, 'src'))
    .filter((file) => readFileSync(file, 'utf8').includes("endsWith('\\n') ? content"))
    .map((file) => path.relative(ROOT, file).replace(/\\/g, '/'))
  assert.deepEqual(
    hits,
    ['src/main/skill-path.ts'],
    'two copies of one rule is how main and the agent drifted apart; the home is skillFileText'
  )
})

test('the entry point has no SKILL.md write of its own any more', () => {
  const source = readFileSync(path.join(ROOT, 'src/agent/index.ts'), 'utf8')
  assert.equal((source.match(/writeFile\(/g) ?? []).length, 0, 'every write goes through writeSkillFile')
  // #199 moved the write itself into `skill-store.ts`; the assertion follows the code rather than pinning the
  // file it used to live in - otherwise it reads green while the rule it guards moved somewhere else.
  const store = readFileSync(path.join(ROOT, 'src/agent/skill-store.ts'), 'utf8')
  assert.match(store, /await writeSkillFile\(directory, folder, skillFileText\(content\)\)/, 'and it carries the shared rule')
})
