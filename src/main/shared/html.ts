/**
 * The one HTML escape used by every generated document.
 *
 * Page text is data. This is the boundary where a title, url or article becomes markup, so it has one
 * implementation instead of a copy per page: two copies diverge exactly when one of them learns about
 * a character the other does not.
 *
 * Why this copy survived the merge (#104): it is the one the composition root and the reader already
 * imported, it is table-driven so a sixth character is a one-line addition, and it is the only one with
 * behavioural tests on the exported name. The two that went away were a plain chain of `replace` calls -
 * same semantics, three definitions of the same fact.
 */
const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}

export const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char)
