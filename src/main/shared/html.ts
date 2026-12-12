/**
 * The one HTML escape used by every generated document.
 *
 * Page text is data. This is the boundary where a title, url or article becomes markup, so it has one
 * implementation instead of a copy per page: two copies diverge exactly when one of them learns about
 * a character the other does not.
 */
const ESCAPES: Record<string, string> = {
  '&': '&amp;',
  '<': '&lt;',
  '>': '&gt;',
  '"': '&quot;',
  "'": '&#39;'
}

export const escapeHtml = (value: string): string => value.replace(/[&<>"']/g, (char) => ESCAPES[char] ?? char)
