import { mkdirSync, existsSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, join, resolve } from 'node:path'

export interface SkillInfo {
  name: string
  file: string
  updatedAt: number
}

/**
 * A skill is one Markdown file in Aster’s local skills folder. Front matter and richer
 * composition can arrive later without changing the folder contract.
 */
export class SkillsStore {
  constructor(private readonly directory: string) {
    mkdirSync(this.directory, { recursive: true })
  }

  list(): SkillInfo[] {
    if (!existsSync(this.directory)) return []
    return readdirSync(this.directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /\.md$/i.test(entry.name))
      .map((entry) => {
        const file = join(this.directory, entry.name)
        return {
          name: basename(entry.name, extname(entry.name)),
          file: entry.name,
          updatedAt: statSync(file).mtimeMs
        }
      })
      .sort((left, right) => left.name.localeCompare(right.name))
  }

  read(name: string): string {
    const file = this.resolve(name)
    return readFileSync(file, 'utf8')
  }

  save(name: string, content: string): SkillInfo {
    const safeName = basename(name.trim()).replace(/\.md$/i, '')
    if (!safeName || /[<>:"|?*\0]/.test(safeName)) throw new Error('Invalid skill name.')
    const file = join(this.directory, `${safeName}.md`)
    writeFileSync(file, content.endsWith('\n') ? content : `${content}\n`, { encoding: 'utf8' })
    return { name: safeName, file: `${safeName}.md`, updatedAt: statSync(file).mtimeMs }
  }

  /** Remove one skill file. Missing is false rather than an error: two clicks must not fail the second. */
  remove(name: string): boolean {
    const file = this.resolve(name)
    if (!existsSync(file)) return false
    rmSync(file)
    return true
  }

  private resolve(name: string): string {
    const requested = resolve(this.directory, `${basename(name)}.md`)
    const root = resolve(this.directory)
    if (requested !== root && !requested.startsWith(`${root}\\`)) {
      throw new Error('Skill names may not leave the skills folder.')
    }
    return requested
  }
}
