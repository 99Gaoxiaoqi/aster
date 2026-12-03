/**
 * A filename shortened in the middle for a one-line notice.
 *
 * Why the middle and not the end: the end of a filename is its extension, and a list of rows reading
 * `a8f4c…` tells nobody whether the thing they just downloaded is an installer, an archive or a picture.
 * Keeping the start shows which file it is; keeping the extension shows what can open it.
 *
 * Character-wise, not code-unit-wise: an emoji or a CJK character is one decision for the reader, and
 * slicing a surrogate pair in half produces a replacement character in the toast.
 */

/** Extensions longer than this are not extensions; they are the rest of the name with a dot in it. */
const LONGEST_EXTENSION = 12

export const ellipsizeMiddle = (text: string, max: number): string => {
  const characters = Array.from(text)
  if (max <= 0) return ''
  if (characters.length <= max) return text
  if (max === 1) return '…'

  const dot = characters.lastIndexOf('.')
  const rawExtension = dot > 0 && dot >= characters.length - LONGEST_EXTENSION ? characters.slice(dot).join('') : ''
  // An "extension" that would take most of the row is not worth preserving; the file's own start says
  // more about it than `.this-is-not-really-an-extension`.
  const extension = Array.from(rawExtension).length <= Math.floor(max / 2) ? rawExtension : ''
  const extensionLength = extension === '' ? 0 : Array.from(extension).length
  // With an extension the tail is exactly it. Without one, a third of the room keeps both ends
  // recognisable - the same reason a middle ellipsis exists.
  const tailLength = extensionLength > 0 ? extensionLength : Math.max(1, Math.floor((max - 1) / 3))
  const headLength = max - 1 - tailLength
  if (headLength < 1) return characters.slice(0, max - 1).join('') + '…'
  return characters.slice(0, headLength).join('') + '…' + (extension !== '' ? extension : characters.slice(-tailLength).join(''))
}
