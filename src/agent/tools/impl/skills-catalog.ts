/**
 * The three reads a turn does on the skills folder: the catalog for the prompt, the list for
 * `list_skills`, and one file for `read_skill`.
 *
 * Moved out of `agent/index.ts` (2026-12-12, #106, knife 2). The folder is a parameter instead of
 * module state, so this file is pure over its input and can be tested without a process. The one
 * behaviour that changes with it: a turn that reads the folder while `configure` is swapping it
 * sees the value it started with, where before each call re-read the variable. `skillsDirectory`
 * is set once per configure, so the two agree in practice.
 */
import { readFile, readdir, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { SKILL_FILE_NAME, skillFilePath } from '../../../main/skill-path'
import { buildSkillCatalog, summarizeSkill } from '../../skill-catalog'
import { LOCAL_SKILLS_NOT_CONFIGURED } from '../../skill-errors'

/**
 * The skills as a prompt fragment, with one line of summary each.
 * 
 * Read per turn rather than cached: a skill the user saved a minute ago should be usable in the next
 * message, and the read is a handful of small files.
 */
export async function skillCatalog(skillsDirectory: string): Promise<string> {
  if (!skillsDirectory) return ''
  try {
    const entries = await listSkills(skillsDirectory)
    const catalog = []
    for (const entry of entries) {
      let content = ''
      try {
        content = await readSkill(skillsDirectory, entry.name)
      } catch {
        content = ''
      }
      catalog.push({ name: entry.name, summary: summarizeSkill(content) })
    }
    return buildSkillCatalog(catalog)
  } catch {
    // A directory that cannot be read is not a reason to fail a turn: the prompt simply has no catalog,
    // and `read_skill` still works by name.
    return ''
  }
}

export async function listSkills(skillsDirectory: string): Promise<Array<{ name: string; file: string; updatedAt: number }>> {
  if (!skillsDirectory) return []
  const entries = await readdir(skillsDirectory, { withFileTypes: true })
  const skills = []
  for (const entry of entries) {
    // A skill is a folder holding SKILL.md; a stray Markdown file is what the store migrates, not a skill.
    if (!entry.isDirectory()) continue
    const file = join(skillsDirectory, entry.name, SKILL_FILE_NAME)
    let stats
    try {
      stats = await stat(file)
    } catch {
      continue
    }
    skills.push({
      name: entry.name,
      file: `${entry.name}/${SKILL_FILE_NAME}`,
      updatedAt: stats.mtimeMs
    })
  }
  return skills.sort((left, right) => left.name.localeCompare(right.name))
}

export async function readSkill(skillsDirectory: string, name: string): Promise<string> {
  if (!skillsDirectory) throw new Error(LOCAL_SKILLS_NOT_CONFIGURED)
  // `skillId` refuses the separators itself, so the path cannot leave the folder by construction.
  return readFile(skillFilePath(skillsDirectory, name), 'utf8')
}
