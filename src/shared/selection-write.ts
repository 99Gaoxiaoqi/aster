/**
 * How a selection is written back, and when it must not be.
 *
 * Two rules live here because they are the two places a write can do harm, and both can be checked
 * without a page:
 *
 *   a password field never accepts text from the agent. Its selection text is not reported either;
 *   the field is reported as a password target and nothing more.
 *
 *   modes mean what they say. `replace` covers the selection, `insert` puts the text where the
 *   selection starts without removing it, and `after` appends after it. The page script implements
 *   the same three operations; this module is the vocabulary both sides agree on.
 */
export const SELECTION_WRITE_MODES = ['replace', 'insert', 'after'] as const

export type SelectionWriteMode = (typeof SELECTION_WRITE_MODES)[number]

export const isSelectionWriteMode = (value: unknown): value is SelectionWriteMode =>
  typeof value === 'string' && (SELECTION_WRITE_MODES as readonly string[]).includes(value)

export interface SelectionTargetInfo {
  readonly kind: 'input' | 'textarea' | 'contenteditable' | 'other'
  readonly password: boolean
}

export type WriteRefusal = 'no-target' | 'password' | 'not-editable'

export const selectionTargetOf = (value: unknown): SelectionTargetInfo | null => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const kind =
    record.kind === 'input' || record.kind === 'textarea' || record.kind === 'contenteditable' ? record.kind : 'other'
  return { kind, password: record.password === true }
}

/**
 * Whether a write must be refused before it reaches the page.
 *
 * The page script repeats these checks - it has to, because the target can be replaced between the
 * card opening and the button press - but main refuses first so a password field is never even asked
 * to accept an edit.
 */
export const writeRefusal = (target: SelectionTargetInfo | null): WriteRefusal | null => {
  if (target === null || target.kind === 'other') return 'no-target'
  if (target.password) return 'password'
  return null
}

/** What a page-side write needs: the range the card was opened over. */
export interface SelectionSpan {
  readonly start: number
  readonly end: number
}

/**
 * Where the text goes for one mode, as field offsets and which edge the caret should sit at before
 * the insert. `null` means the span itself is unusable (reversed, or past the field's contents).
 */
export const writeSpanFor = (
  mode: SelectionWriteMode,
  span: SelectionSpan,
  valueLength: number
): { readonly start: number; readonly end: number } | null => {
  const start = Math.min(Math.max(0, Math.min(span.start, span.end)), valueLength)
  const end = Math.min(valueLength, Math.max(span.start, span.end))
  if (end < start) return null
  if (mode === 'replace') return { start, end }
  if (mode === 'insert') return { start, end: start }
  return { start: end, end }
}
