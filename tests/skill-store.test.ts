/**
 * @kind regression
 *
 * #199 moved the skills folder out of the entry point: what the model is shown (`describeExistingSkills`),
 * the one write (`saveSkillFile`), and the two helpers that only the offer pipeline used
 * (`occurrenceEvidence`, `suggestDescription`).
 *
 * The entry point cannot be imported in a test (it needs an Electron parent port), so before this move none
 * of it had behaviour tests - the shape of the catalogue line and the bytes on disk were only ever read by
 * eye. These cases pin both against a real temp folder, and one case pins that the entry point no longer
 * carries its own copy.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createSkillStore, occurrenceEvidence, suggestDescription } from '../src/agent/skill-store'

const ROOT = process.env.ASTER_REPO_ROOT ?? ''
if (ROOT === '') throw new Error('the test runner must pass ASTER_REPO_ROOT')

const withSkills = async (run: (directory: string) => Promise<void> | void): Promise<void> => {
  const directory = mkdtempSync(path.join(tmpdir(), 'skill-store-'))
  try {
    await run(directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

const writeSkill = (root: string, id: string, content: string): void => {
  mkdirSync(path.join(root, id), { recursive: true })
  writeFileSync(path.join(root, id, 'SKILL.md'), content)
}

test('the catalogue is one line per skill, with its description when the frontmatter has one', async () => {
  await withSkills(async (directory) => {
    writeSkill(directory, 'weekly-report', '---\nname: Weekly report\ndescription: Builds the weekly numbers\n---\n\nSteps.\n')
    // No frontmatter at all: the summary line stands in, exactly as the menu row does.
    writeSkill(directory, 'tidy-tabs', 'Close the leftovers.\n')

    const { text, names } = await createSkillStore(() => directory).describeExistingSkills()

    assert.deepEqual(names, ['tidy-tabs', 'weekly-report'], 'names come back sorted, as the folder lists them')
    assert.equal(text, [
      '- tidy-tabs: Close the leftovers.',
      '- weekly-report: Builds the weekly numbers'
    ].join('\n'))
  })
})

test('an unconfigured agent lists no skills, and refuses to write', async () => {
  const store = createSkillStore(() => '')
  assert.deepEqual(await store.describeExistingSkills(), { text: '', names: [] }, 'listing is empty, not an error')
  await assert.rejects(store.saveSkillFile('weekly', 'body'), /^Error: Local skills are not configured\.$/)
})

test('a save lands as one file, with the shared newline rule and no temp left behind', async () => {
  await withSkills(async (directory) => {
    const store = createSkillStore(() => directory)
    await store.saveSkillFile('weekly', 'no trailing newline')

    assert.equal(readFileSync(path.join(directory, 'weekly', 'SKILL.md'), 'utf8'), 'no trailing newline\n')
    // The id is resolved again here on purpose (callers already pass one); a path-shaped value must still be
    // reduced rather than escaping the folder.
    await store.saveSkillFile('nested/plain', 'body')
    assert.equal(readFileSync(path.join(directory, 'plain', 'SKILL.md'), 'utf8'), 'body\n')
  })
})

test('a name that cannot be a folder is refused with the message the interface shows', async () => {
  await withSkills(async (directory) => {
    await assert.rejects(createSkillStore(() => directory).saveSkillFile('..', 'body'), /^Error: 技能名不能作为文件夹名。$/)
  })
})

test('evidence quotes the ask and the answer that followed it, and nothing else', () => {
  const chats = {
    load: (id: string) => id !== 'chat-1'
      ? null
      : {
          messages: [
            { role: 'user', text: 'make me  a   weekly report' },
            { role: 'assistant', text: 'Here is how.', kind: undefined },
            { role: 'user', text: 'unrelated follow-up' }
          ]
        }
  }

  const evidence = occurrenceEvidence(chats, ['chat-1', 'chat-gone'], 'Make me a weekly report')
  assert.equal(evidence, '### chat-1\nUSER: make me  a   weekly report\nASSISTANT: Here is how.')
  assert.equal(occurrenceEvidence(null, ['chat-1'], 'anything'), '', 'no chat storage is no evidence, not a throw')
})

test('a description is one line, clipped to the row width', () => {
  // Collapses runs of whitespace but does not trim the ends; that is what the row renders today, and this cut
  // moves the function rather than changing it.
  assert.equal(suggestDescription('  weekly\n\nreport\tfor the team  '), ' weekly report for the team ')
  assert.equal(suggestDescription('x'.repeat(200)).length, 120)
})

test('the entry point no longer defines any of the four', () => {
  const source = readFileSync(path.join(ROOT, 'src/agent/index.ts'), 'utf8')
  for (const name of ['describeExistingSkills', 'occurrenceEvidence', 'suggestDescription', 'saveSkillFile']) {
    assert.doesNotMatch(
      source,
      new RegExp(`(function|const)\\s+${name}\\b`),
      `${name} belongs to skill-store.ts now; a second copy in the entry point is how the two drift`
    )
  }
  assert.match(source, /const skillStore = createSkillStore\(\(\) => skillsDirectory\)/, 'the entry point holds the store, not the code')
})
