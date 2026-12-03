/**
 * Ordering and filtering for the skills list, kept out of the component so both can be exercised
 * without a window.
 *
 * A skills directory is written by other tools and by the agent itself, so the order on disk is
 * whatever happened last - not what a person wants to see.
 */

export interface SkillRow {
  name: string
  file: string
  updatedAt: number
  /** Frontmatter facts, when the file has them. Optional so a row without them still sorts and filters. */
  description?: string
  version?: string
  sites?: string[]
  inputs?: Array<{ name: string; label?: string; placeholder?: string; example?: string; required?: boolean }>
  icon?: string
}

/** Most recently changed first: the skill someone just edited is the one they opened the panel for. */
export const sortSkills = (rows: readonly SkillRow[]): SkillRow[] =>
  [...rows].sort((left, right) => {
    if (right.updatedAt !== left.updatedAt) return right.updatedAt - left.updatedAt
    // Ties broken by name so the list does not reorder itself between two reads of the same folder.
    return left.name.localeCompare(right.name)
  })

/**
 * Filter by name or path, case-insensitively.
 *
 * Matches the path too: a folder of skills often has names that look alike (`build`, `build-deploy`)
 * while the path is what distinguishes them.
 */
export const filterSkills = (rows: readonly SkillRow[], query: string): SkillRow[] => {
  const needle = query.trim().toLowerCase()
  if (needle === '') return [...rows]
  return rows.filter((row) => row.name.toLowerCase().includes(needle) || row.file.toLowerCase().includes(needle))
}

/**
 * Whether saving is allowed right now, and why not.
 *
 * The panel disables the button rather than letting the save fail on the store side: a click that
 * produces an error message is worse than a button that says what it is waiting for.
 */
export const saveState = (
  selected: SkillRow | null,
  draft: string,
  saved: string | null
): { canSave: boolean; reason?: 'no-selection' | 'empty' | 'unchanged' } => {
  if (selected === null) return { canSave: false, reason: 'no-selection' }
  if (draft.trim() === '') return { canSave: false, reason: 'empty' }
  if (saved !== null && draft === saved) return { canSave: false, reason: 'unchanged' }
  return { canSave: true }
}
