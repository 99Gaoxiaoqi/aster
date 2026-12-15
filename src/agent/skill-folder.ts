/**
 * Which folder a saved skill goes into, decided in one place.
 *
 * The bug this pins: a second invitation for a *different* request produced the same skill name, and the
 * writer treated the name collision as an instruction to replace. Two tasks ended up in one skill, its name
 * still described the first, and nothing said the earlier content had been overwritten.
 *
 * The model is already told the rule (see `skillWriter` in `background-turn.ts`, and the prompt it sends):
 * update an existing skill by putting its exact
 * name in `replaces`, otherwise leave `replaces` empty. So the only thing this function has to get right is
 * refusing to invent a `replaces` the model did not write. A collision with a folder the model never
 * mentioned is a *new* skill, and `unusedSkillId` is already the code that names those (`foo`, `foo-2`, …).
 *
 * Kept out of the agent so the four cases can be asserted without a model, a chat, or a file system: the
 * caller passes what exists on disk.
 */

export interface SkillFolderInput {
  /** The model's `replaces`, already trimmed. Empty when it did not ask to replace anything. */
  declared: string
  /** The model's skill name, used for the folder when nothing is declared. */
  name: string
  /** Folder ids that exist on disk, as `describeExistingSkills` reports them. */
  existing: readonly string[]
}

export type SkillFolderPlan =
  /** Write into this existing folder; `previous` is worth keeping for Undo. */
  | { id: string; mode: 'replace' }
  /**
   * Make a new folder. `renamed` is true when the wanted id was taken by a skill the model never
   * mentioned, so the card can say which folder it actually landed in.
   */
  | { id: string; mode: 'create'; renamed: boolean }

/** `id`, else `id-2`, `id-3`… — the same shape as `unusedSkillId`, over a list instead of a directory. */
const freeId = (taken: ReadonlySet<string>, wanted: string): string => {
  if (!taken.has(wanted)) return wanted
  for (let number = 2; ; number += 1) {
    const candidate = `${wanted}-${number}`
    if (!taken.has(candidate)) return candidate
  }
}

export const planSkillFolder = (input: SkillFolderInput, slug: (name: string) => string): SkillFolderPlan => {
  const declared = input.declared.trim()
  // A declared name only replaces a skill that is on disk right now. A model that names something else
  // must not be able to overwrite a folder by guessing, and a stale declaration is a new skill.
  if (declared !== '' && input.existing.includes(declared)) return { id: declared, mode: 'replace' }
  const wanted = slug(input.name)
  const id = freeId(new Set(input.existing), wanted)
  return { id, mode: 'create', renamed: id !== wanted }
}
