/**
 * What Undo on a saved-skill card does, decided without touching a file.
 *
 * The card records the content it last wrote (`content`) and the snapshot it replaced (`previous`).
 * Undo restores the snapshot, not the current value: an edit made through the card changes `content`,
 * and comparing the file to `content` before writing `content` back again would "undo" nothing while
 * still marking the card undone. The comparison stays, but only to detect a change this card did not
 * make - writing over that would discard someone's later work, and saying success would hide it.
 */
export interface SkillUndoCard {
  action: 'created' | 'updated'
  name: string
  /** The file content this card last wrote. */
  content: string
  /** The content before the save; null when the card created the file. */
  previous: string | null
  undone?: boolean
}

export type SkillUndoPlan =
  | { kind: 'already-undone' }
  /** The desired end state is already true: the created file is gone. */
  | { kind: 'already-absent' }
  | { kind: 'delete' }
  | { kind: 'restore'; content: string }
  | { kind: 'refused'; reason: 'missing' | 'changed' | 'no-snapshot' }

const sameFile = (current: string, written: string): boolean =>
  normalizeSkillText(current) === normalizeSkillText(written)

/**
 * The text a skill file holds, without writing it. CRLF and trailing whitespace are not content for
 * this comparison: `saveSkillFile` adds a final newline, a card edit may not, and treating that as
 * "someone else changed the file" would refuse a legitimate Undo.
 */
export const normalizeSkillText = (text: string): string =>
  text.replace(/\r\n/g, '\n').replace(/\s+$/, '')

/** What a save did to a folder, decided from the content that was already there. */
export interface SavedSkillCardSeed {
  action: 'created' | 'updated'
  name: string
  content: string
  previous: string | null
}

/**
 * A created suggestion can land on an existing file name (`suggestionSkillName` slugifies a name
 * the model wrote). Recording that as "created" with no snapshot told Undo to delete a file this
 * save never created. The folder's prior content decides the action, not which branch picked it.
 */
export const savedSkillCard = (
  folder: string,
  existing: string | null,
  written: string
): SavedSkillCardSeed => ({
  action: existing === null ? 'created' : 'updated',
  name: folder,
  content: written,
  previous: existing
})

export const planSkillUndo = (card: SkillUndoCard, current: string | null): SkillUndoPlan => {
  if (card.undone === true) return { kind: 'already-undone' }
  if (current === null) {
    return card.action === 'created' ? { kind: 'already-absent' } : { kind: 'refused', reason: 'missing' }
  }
  if (!sameFile(current, card.content)) return { kind: 'refused', reason: 'changed' }
  if (card.action === 'created') return { kind: 'delete' }
  if (card.previous === null) return { kind: 'refused', reason: 'no-snapshot' }
  return { kind: 'restore', content: card.previous }
}
