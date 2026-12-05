/**
 * The two questions a markdown table cell has to answer before it is drawn.
 *
 * A table in an agent's reply comes from a chat message, not from the app's layout: a pasted URL can be
 * hundreds of characters with no space in it, and the browser's default table layout sizes the column to
 * that one cell - the table then pushes the panel sideways and clips every other cell. The stylesheet
 * gives the table a fixed layout, so the cell itself decides whether its text may wrap;
 * `isUrlText` is that decision, and `textOf` produces the `title` attribute that keeps the full value
 * reachable once the url cell ellipsizes.
 *
 * Kept out of the component so the rule can be tested without rendering: a test that only looks at CSS
 * cannot see which cells get the class, and a render test cannot see the computed layout.
 */

/** A whole cell that is one address: a scheme, or a host with an optional path/query/fragment. */
const SCHEME_URL = /^[a-z][a-z0-9+.-]*:\/\/\S+$/i
const HOST_URL = /^(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}(?::\d+)?(?:[/?#]\S*)?$/i

/**
 * True when the cell holds nothing but an address - the one kind of cell that must stay on a single line.
 *
 * Deliberately whole-cell: a sentence that mentions a url ("see accounts.google.com for details") has
 * spaces and breaks like any other prose. Trimmed first, because markdown pads cell text with newlines.
 */
export const isUrlText = (text: string): boolean => {
  const trimmed = text.trim()
  return trimmed !== '' && (SCHEME_URL.test(trimmed) || HOST_URL.test(trimmed))
}

/** The plain text of rendered children, flattened - the value the ellipsis hides. */
export const textOf = (node: unknown): string => {
  if (typeof node === 'string') return node
  if (typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  if (typeof node === 'object' && node !== null) {
    if (!('props' in node)) return ''
    const props = node.props
    if (typeof props !== 'object' || props === null || !('children' in props)) return ''
    return textOf(props.children)
  }
  return ''
}
