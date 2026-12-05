/**
 * The skills folder's shape: one folder per skill, `SKILL.md` inside it.
 *
 * A skill is a folder because a skill can be more than one file - a template, a table - and those
 * travel with the instructions when the folder is copied. The single-file layout this store wrote
 * before is still found in existing folders, so the store migrates it; these tests hold both halves:
 * a save that produces the folder layout, and a migration that does not lose or overwrite a file.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { SkillsStore } from '../src/main/skills-store.js'
import { SKILL_FILE_NAME } from '../src/main/skill-path.js'

const withRoot = (run: (root: string) => void): void => {
  const root = mkdtempSync(join(tmpdir(), 'aster-skills-format-'))
  try {
    run(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('saving writes <name>/SKILL.md and the list reports that path', () => {
  withRoot((root) => {
    const store = new SkillsStore(root)
    const saved = store.save('weekly-review', '# Review\n')
    assert.equal(saved.name, 'weekly-review')
    assert.equal(saved.file, `weekly-review/${SKILL_FILE_NAME}`)
    assert.equal(readFileSync(join(root, 'weekly-review', SKILL_FILE_NAME), 'utf8'), '# Review\n')
    assert.deepEqual(store.list().map((row) => [row.name, row.file]), [['weekly-review', `weekly-review/${SKILL_FILE_NAME}`]])
    assert.equal(store.read('weekly-review'), '# Review\n')
  })
})

test('supporting files in a skill folder do not hide it, and leave with it', () => {
  withRoot((root) => {
    const store = new SkillsStore(root)
    store.save('shipping', '# Ship\n')
    writeFileSync(join(root, 'shipping', 'template.txt'), 'label: {{id}}')
    assert.equal(store.list().length, 1, 'the folder is the skill; an extra file is part of it')
    assert.equal(store.remove('shipping'), true)
    assert.equal(existsSync(join(root, 'shipping')), false, 'removal takes the folder, including the template')
  })
})

test('a loose <name>.md from the single-file layout is migrated, content intact', () => {
  withRoot((root) => {
    writeFileSync(join(root, 'daily.md'), '---\nname: Daily\n---\n\n# Daily\n')
    const store = new SkillsStore(root)
    assert.equal(existsSync(join(root, 'daily.md')), false, 'the loose file is moved, not copied')
    assert.equal(store.list().map((row) => row.name).join(','), 'daily')
    assert.equal(store.read('daily'), '---\nname: Daily\n---\n\n# Daily\n')
  })
})

test('a loose file never overwrites a folder that already owns the name', () => {
  withRoot((root) => {
    const store = new SkillsStore(root)
    store.save('taken', '# Folder version\n')
    writeFileSync(join(root, 'taken.md'), '# Loose version\n')
    // A second store is what a restart is; its migration runs with the folder already there.
    const reopened = new SkillsStore(root)
    assert.equal(reopened.read('taken'), '# Folder version\n')
    assert.equal(existsSync(join(root, 'taken.md')), true, 'the stray file is left for the person, not deleted')
  })
})

test('a folder without SKILL.md is not a skill', () => {
  withRoot((root) => {
    const store = new SkillsStore(root)
    mkdirSync(join(root, 'not-a-skill'))
    writeFileSync(join(root, 'not-a-skill', 'notes.txt'), 'x')
    assert.deepEqual(store.list(), [])
  })
})
