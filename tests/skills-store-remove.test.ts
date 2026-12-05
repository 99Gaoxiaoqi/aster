/**
 * @kind regression
 *
 * Deleting a skill is the one skills-store operation that removes a folder. Two clicks must not make the
 * second one an error, and a name with a path in it must not reach outside the skills folder.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { SkillsStore } from '../src/main/skills-store.js'

test('removing a skill deletes its file; removing it again is false, not a throw', () => {
  const root = mkdtempSync(join(tmpdir(), 'aster-skills-'))
  try {
    const store = new SkillsStore(root)
    store.save('daily', '# Daily\n')
    assert.equal(store.remove('daily'), true)
    assert.equal(existsSync(join(root, 'daily', 'SKILL.md')), false)
    assert.equal(store.remove('daily'), false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a path in the name is reduced to a file inside the folder, never outside it', () => {
  const root = mkdtempSync(join(tmpdir(), 'aster-skills-'))
  const outside = join(root, '..', 'outside-skill.md')
  try {
    const store = new SkillsStore(join(root, 'skills'))
    writeFileSync(outside, 'not ours')
    assert.equal(store.remove('../outside-skill'), false)
    assert.equal(existsSync(outside), true)
  } finally {
    rmSync(outside, { force: true })
    rmSync(root, { recursive: true, force: true })
  }
})
