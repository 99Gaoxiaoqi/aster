/**
 * The skills folder, as the agent sees it: what is already there, and the one way a file is written.
 *
 * Two things live here because they are the same subject - the folder on disk. Reading it gives the model a
 * one-line catalogue so it can update a skill instead of duplicating one; writing it goes through the atomic
 * path (`writeSkillFile`: temp file, then rename) with the final-newline rule applied once, in `skillFileText`.
 *
 * Why a module and not four functions in the entry point: the entry point could not be tested - it needs an
 * Electron parent port - so the shape of "what the model is shown" and "what lands on disk" was only ever
 * read by eye. Here both can be asserted against a temp folder.
 *
 * `skillsDirectory` is a getter on purpose. It is assigned when the agent is configured, so a value captured
 * at construction would be the empty string on a path that runs first.
 */
import { skillFileText, skillId } from '../main/skill-path'
import { parseSkillFile } from '../shared/skill-file'
import { normaliseRequest, suggestionSkillName } from '../shared/skill-suggestions'
import { summarizeSkill } from './skill-catalog'
import { LOCAL_SKILLS_NOT_CONFIGURED } from './skill-errors'
import { listSkills, readSkill } from './tools/impl/skills-catalog'
import { changeSkills, unusedSkillId, writeSkillFile } from './site-learning'

/** The one thing evidence extraction reads from chat storage: a chat by id, or null when it is gone. */
export interface EvidenceChats {
  load(id: string): { messages: readonly EvidenceMessage[] } | null
}

interface EvidenceMessage {
  role: string
  text: string
  kind?: string
}

export interface SkillStore {
  /** The folder as configured right now, `''` before the agent has one. Callers guard on this. */
  directory(): string
  /** Existing skills, one line each, so the writer can choose to update rather than duplicate. */
  describeExistingSkills(): Promise<{ text: string; names: string[] }>
  /** Writes one skill's `SKILL.md` for a folder name that is already resolved. */
  saveSkillFile(id: string, content: string, directory?: string): Promise<void>
  /**
   * Writes a NEW skill's first draft and answers the folder it landed in.
   *
   * The free-id choice and the write share `changeSkills`, the same lock site learning and the chat
   * path take: two writers must never make the same new skill. All three parts belong together, which
   * is why this is one call here rather than three calls at the pipeline.
   */
  create(content: string, suggestedName: string): Promise<string>
}

export function createSkillStore(skillsDirectory: () => string): SkillStore {
  // No guard here: an unconfigured agent lists no skills (`listSkills('')` answers []) rather than failing,
  // which is what the entry point did before this move. Only a write refuses to proceed without a folder.
  const describeExistingSkills = async (): Promise<{ text: string; names: string[] }> => {
    const directory = skillsDirectory()
    const entries = await listSkills(directory).catch(() => [])
    const lines: string[] = []
    for (const entry of entries) {
      const content = await readSkill(directory, entry.name).catch(() => '')
      const description = parseSkillFile(content).meta.description ?? summarizeSkill(content, 100)
      lines.push(`- ${entry.name}${description === '' ? '' : `: ${description}`}`)
    }
    return { text: lines.join('\n'), names: entries.map((entry) => entry.name) }
  }

  /**
   * Writes one skill's `SKILL.md` for a folder name that is already resolved.
   *
   * Every caller hands in an id: `changeSkills` resolved the folder before the save, and a saved-skill card
   * carries the folder it was written to. `skillId` therefore runs over input it has already produced - a
   * second pass that changes nothing, kept so an empty or path-shaped value is still refused here rather
   * than reaching the file system.
   */
  const saveSkillFile = async (id: string, content: string, targetDirectory?: string): Promise<void> => {
    const directory = targetDirectory ?? skillsDirectory()
    if (!directory) throw new Error(LOCAL_SKILLS_NOT_CONFIGURED)
    let folder: string
    try {
      folder = skillId(id)
    } catch {
      throw new Error('技能名不能作为文件夹名。')
    }
    await writeSkillFile(directory, folder, skillFileText(content))
  }

  const directory = (): string => skillsDirectory()

  const create = async (content: string, suggestedName: string): Promise<string> => {
    const dir = skillsDirectory()
    if (!dir) throw new Error(LOCAL_SKILLS_NOT_CONFIGURED)
    return changeSkills(dir, async () => {
      // Chosen inside the lock: the folder list must be the one on disk now, not the one read when the
      // prompt was built.
      const folder = unusedSkillId(dir, suggestionSkillName(suggestedName))
      await writeSkillFile(dir, folder, skillFileText(content))
      return folder
    })
  }

  return { directory, describeExistingSkills, saveSkillFile, create }
}

/** The row's one line, from the request itself when the model's description is missing. */
export const suggestDescription = (text: string): string => text.replace(/\s+/g, ' ').slice(0, 120)

/**
 * What the offer writer reads of one occurrence: the ask, and the answer it got.
 *
 * The chats are a parameter rather than a port: this reads evidence that already exists and never owns it,
 * and passing the store in keeps `createSkillStore` about the skills folder alone.
 */
export function occurrenceEvidence(chats: EvidenceChats | null, chatIds: readonly string[], text: string): string {
  if (chats === null) return ''
  const wanted = normaliseRequest(text)
  const parts: string[] = []
  for (const chatId of chatIds.slice(0, 3)) {
    const record = chats.load(chatId)
    if (record === null) continue
    const lines: string[] = []
    for (let index = 0; index < record.messages.length; index += 1) {
      const message = record.messages[index]
      if (message === undefined || message.kind !== undefined || message.role !== 'user') continue
      if (normaliseRequest(message.text) !== wanted) continue
      lines.push(`USER: ${message.text.trim().slice(0, 600)}`)
      for (let next = index + 1; next < record.messages.length; next += 1) {
        const reply = record.messages[next]
        if (reply === undefined) break
        if (reply.role === 'user') break
        if (reply.kind === undefined && reply.role === 'assistant' && reply.text.trim() !== '') {
          lines.push(`ASSISTANT: ${reply.text.trim().slice(0, 600)}`)
          break
        }
      }
    }
    if (lines.length > 0) parts.push(`### ${chatId}\n${lines.join('\n')}`)
  }
  return parts.join('\n\n')
}
