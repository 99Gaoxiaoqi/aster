/**
 * Detection for titles that are probably UTF-8 read as GBK.
 *
 * The app never rewrites a title on its own. A heuristic cannot tell a genuinely odd but valid title
 * from a damaged one, and overwriting the original is unrecoverable; the most a loader may do is mark
 * the row so the UI can say "this title looks damaged". Detection is therefore advisory only.
 *
 * The marker set is intentionally narrow: these characters are common in UTF-8-read-as-GBK text and
 * rare in ordinary prose. A false positive costs an annotation, not the title.
 */
const MOJIBAKE_MARKER = /[锛銆鏄鏂囦澶缃鐨涓浜鍦鍜鐩]/

/** Whether the text carries signs of the UTF-8/GBK mix-up. Advisory; never used to change the text. */
export const looksGarbled = (text: string): boolean => MOJIBAKE_MARKER.test(text)
