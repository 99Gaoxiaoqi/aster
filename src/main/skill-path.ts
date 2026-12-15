/**
 * Where a skill lives on disk, in one place.
 *
 * A skill is a folder named for it, holding `SKILL.md` - the Agent Skills layout. The folder is
 * what makes a skill more than one file: a skill that needs a template, a
 * reference table or a script keeps it beside its instructions instead of in a second global folder
 * that has to stay in step with the first. A single `.md` in the skills root is read as the same
 * skill (its instructions), which is what older Aster wrote and what the store migrates on startup.
 *
 * The id rules are here rather than copied into the store, the agent's file tools and the market:
 * three copies of "what a folder name may contain" is three chances for one of them to accept `..`.
 */
import { join } from 'node:path'

/** The file a skill's folder holds, and the only name the store reads for a skill's instructions. */
export const SKILL_FILE_NAME = 'SKILL.md'

/** Characters that cannot be a folder name on any supported platform, plus both separators. */
const UNSAFE_NAME = /[<>:"|?*\0/\\]/

/**
 * The folder name for a skill, from what the person called it.
 *
 * `.md` is accepted and dropped: a name typed as a file ("weekly.md") and one typed as a title
 * ("weekly") are the same skill, and the folder carries no extension. Case is preserved because a
 * Windows folder is case-insensitive while a Linux one is not, and silently folding it would make
 * two machines disagree about which skill exists.
 */
export const skillId = (name: string): string => {
  // `basename` first, so a name that arrives from a path-shaped input ("a/b") is reduced to the last
  // segment rather than refused; the separators are still refused below if they survive.
  const withoutDirectory = name.trim().split(/[\\/]/).pop() ?? ''
  const id = withoutDirectory.replace(/\.md$/i, '')
  if (id === '' || id === '.' || id === '..' || UNSAFE_NAME.test(id)) {
    throw new Error('Invalid skill name.')
  }
  return id
}

/** The `SKILL.md` inside a skill's folder. The id has no separators left, so the join cannot escape. */
export const skillFilePath = (root: string, name: string): string => join(root, skillId(name), SKILL_FILE_NAME)

/** The folder a skill's file lives in, for callers that must remove the whole folder. */
export const skillDirectory = (root: string, name: string): string => join(root, skillId(name))

/** The path a person reads in the editor, relative to the skills root. */
export const skillRelativePath = (name: string): string => `${skillId(name)}/${SKILL_FILE_NAME}`

/**
 * The bytes a `SKILL.md` holds: the text as written, with a final newline if it lacks one.
 *
 * A skill file that ends mid-line trips every editor, diff and `cat` that follows it. Both processes write
 * one - the agent when it saves or learns a skill, main when the store saves from the editor - and each had
 * its own copy of this rule. It lives here because both already import this module and a pure function is
 * the only thing two bundles can share; `renderSkillFile` applies the same rule to a body, and that is the
 * one other place it is written.
 */
export const skillFileText = (content: string): string => (content.endsWith('\n') ? content : `${content}\n`)
