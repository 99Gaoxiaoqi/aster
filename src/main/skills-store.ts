import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync, type Dirent } from 'node:fs'
import { join } from 'node:path'

import { SKILL_FILE_NAME, skillDirectory, skillFilePath, skillId, skillRelativePath } from './skill-path'

export interface SkillInfo {
  name: string
  /** `<name>/SKILL.md`, relative to the skills folder: what the editor shows and the person recognises. */
  file: string
  updatedAt: number
}

/**
 * Skills on disk: one folder per skill, holding `SKILL.md` (the Agent Skills layout).
 *
 * The folder is the unit now, not the Markdown file, because a skill can have more than instructions:
 * a template it fills, a table it looks things up in. Putting those in a global side folder would
 * make every skill read the whole folder to find its own; beside the `SKILL.md` they travel with it
 * when the folder is copied, which is what makes a skill portable.
 *
 * What this store did before - one `<name>.md` in the root - is still what a folder of skills may
 * already contain, so the constructor migrates: `<name>.md` becomes `<name>/SKILL.md`. It does not
 * overwrite: a folder that already owns the name keeps it, and the stray file is left for the person
 * (the list only reads folders, so nothing half-moved is offered as a skill).
 */
export class SkillsStore {
  constructor(private readonly directory: string) {
    mkdirSync(this.directory, { recursive: true })
    this.migrateLooseFiles()
  }

  list(): SkillInfo[] {
    if (!existsSync(this.directory)) return []
    const skills: SkillInfo[] = []
    for (const entry of readdirSync(this.directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const file = join(this.directory, entry.name, SKILL_FILE_NAME)
      if (!existsSync(file)) continue
      skills.push({
        name: entry.name,
        file: `${entry.name}/${SKILL_FILE_NAME}`,
        updatedAt: statSync(file).mtimeMs
      })
    }
    return skills.sort((left, right) => left.name.localeCompare(right.name))
  }

  read(name: string): string {
    return readFileSync(skillFilePath(this.directory, name), 'utf8')
  }

  save(name: string, content: string): SkillInfo {
    const id = skillId(name)
    const folder = skillDirectory(this.directory, id)
    mkdirSync(folder, { recursive: true })
    const file = skillFilePath(this.directory, id)
    writeFileSync(file, content.endsWith('\n') ? content : `${content}\n`, { encoding: 'utf8' })
    return { name: id, file: skillRelativePath(id), updatedAt: statSync(file).mtimeMs }
  }

  /**
   * Remove one skill's folder. Missing is false rather than an error: two clicks must not fail the
   * second. The whole folder goes with it - a removed skill's template is not left behind under a
   * name that no longer lists it.
   */
  remove(name: string): boolean {
    const folder = skillDirectory(this.directory, name)
    if (!existsSync(folder)) return false
    rmSync(folder, { recursive: true })
    return true
  }

  /**
   * Move `<name>.md` files left by the single-file format into `<name>/SKILL.md`.
   *
   * A failure here must not stop the store: a read-only folder still lists the folders that exist,
   * and a file that cannot be moved is left exactly where it was rather than half-copied.
   */
  private migrateLooseFiles(): void {
    let entries: Dirent[]
    try {
      entries = readdirSync(this.directory, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (!entry.isFile() || !/\.md$/i.test(entry.name)) continue
      let id: string
      try {
        id = skillId(entry.name)
      } catch {
        continue
      }
      const folder = skillDirectory(this.directory, id)
      if (existsSync(folder)) continue
      try {
        mkdirSync(folder, { recursive: true })
        renameSync(join(this.directory, entry.name), join(folder, SKILL_FILE_NAME))
      } catch {
        // Leave the file where it is. Creating the folder and failing the rename is not a skill either;
        // an empty folder is skipped by `list` because it has no SKILL.md.
      }
    }
  }
}
