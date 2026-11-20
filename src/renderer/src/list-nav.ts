/**
 * Moving a highlight through a list, wrapping at both ends.
 *
 * Extracted because two surfaces need the same rule and the second one was about to write it again: the address
 * bar's suggestion list already had it, and the new-tab page needs it for arrow keys. The rule is small, which is
 * exactly why a copy of it would look harmless and then diverge on the one case that matters (wrapping at the
 * top, which nobody tests twice).
 *
 * `-1` is a real state, not a sentinel of convenience: it is where the highlight is before the first ArrowDown,
 * and it is what makes Enter fall back to "the text as typed" instead of choosing a row nobody highlighted.
 */
export const nextIndex = (current: number, length: number, delta: 1 | -1): number => {
  if (length <= 0) return -1
  if (current < 0 || current >= length) return delta === 1 ? 0 : length - 1
  return (current + delta + length) % length
}
