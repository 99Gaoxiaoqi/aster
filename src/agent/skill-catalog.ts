/**
 * A few lines of the system prompt that make saved skills visible to the model.
 *
 * The problem this solves is not "the skills are missing" - it is that they exist on disk and the
 * model has no way to know that. A capability nobody is told about is indistinguishable from one that
 * was never built, which is the same shape as a tool that is registered but never described.
 *
 * Pure on purpose: the caller reads the folder, this decides what a prompt can say about it.
 */

export interface CatalogEntry {
  name: string
  summary: string
}

/** How many skills are described inline. Past this the block stops being a hint and becomes noise. */
export const CATALOG_LIMIT = 12

/** Longest summary kept inline; a paragraph in a prompt crowdts out the instructions around it. */
export const SUMMARY_LIMIT = 80

/**
 * One readable line from a skill's markdown, or an empty string if there is nothing to say.
 *
 * Headings are skipped: in a `SKILL.md` the heading is the name again, so repeating it as the summary
 * costs a line and tells the model nothing it did not already have.
 */
export const summarizeSkill = (content: string, limit: number = SUMMARY_LIMIT): string => {
  const lines = content.split(/\r?\n/)
  let inFence = false
  for (const raw of lines) {
    const line = raw.trim()
    // A fenced block is not prose: its first line is code, and quoting it as a description would
    // tell the model the skill begins with `const x = 1`.
    if (line.startsWith('```')) {
      inFence = !inFence
      continue
    }
    if (inFence) continue
    if (line === '') continue
    if (line.startsWith('#')) continue
    // Strip the lightest markdown so the prompt does not carry asterisks and backticks.
    const cleaned = line
      .replace(/^[-*+]\s+/, '')
      .replace(/\*\*|__|`/g, '')
      .replace(/\s+/g, ' ')
      .trim()
    if (cleaned === '') continue
    return cleaned.length > limit ? cleaned.slice(0, limit - 1).trimEnd() + '…' : cleaned
  }
  return ''
}

/**
 * The catalog block, or the empty string when there is nothing to describe.
 *
 * Empty means empty: a prompt that says "no skills available" spends tokens teaching the model a fact
 * that costs it nothing to learn by calling `list_skills`, and reads as a capability that exists and
 * is broken rather than one that is simply unused. The same reasoning applies to a limit of zero: a
 * header plus "N more not listed" is more misleading than saying nothing.
 *
 * English on purpose - this text lands in an English system prompt, and mixing languages inside one
 * prompt costs tokens in both.
 */
export const buildSkillCatalog = (entries: readonly CatalogEntry[], limit: number = CATALOG_LIMIT): string => {
  const max = Number.isFinite(limit) ? Math.max(0, Math.floor(limit)) : 0
  const seen = new Set<string>()
  const usable: CatalogEntry[] = []
  for (const entry of entries) {
    const name = entry.name.trim()
    if (name === '') continue
    // Two rows with the same name give the model a choice it cannot see the point of, and the
    // second one is paid for on every request. Windows also compares filenames without case.
    const key = name.toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    usable.push({ name, summary: entry.summary.trim() })
  }
  if (max === 0 || usable.length === 0) return ''

  const shown = usable.slice(0, max)
  const lines = shown.map((entry) => (entry.summary === '' ? '- ' + entry.name : '- ' + entry.name + ': ' + entry.summary))

  const hidden = usable.length - shown.length
  const header = 'Skills saved on this computer (read one with read_skill before a task it covers):'
  const tail = hidden > 0 ? '\n(' + hidden + ' more not listed; list_skills shows them.)' : ''
  return header + '\n' + lines.join('\n') + tail
}
