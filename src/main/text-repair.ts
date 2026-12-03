/**
 * Repairing text that was UTF-8 decoded as GBK.
 *
 * Chrome and Edge write `Bookmarks` as UTF-8. A title that reads `鏂板缓鏂囦欢澶` was originally
 * `新增文件夹`: its UTF-8 bytes were decoded as GBK somewhere, and the result was then stored as if it
 * were text. The bytes are not lost - the mojibake string maps back through GBK to the original UTF-8
 * byte sequence - so a title can be repaired exactly, not guessed at.
 *
 * The reverse direction needs a GBK *encoder*, which Node does not ship. Building one by walking the
 * two-byte GBK space with `TextDecoder('gbk')` costs one pass of ~24k decodes and is done lazily, only
 * when a title actually looks like mojibake.
 */

/** Characters that appear constantly in UTF-8-read-as-GBK text and rarely in real prose. */
const MOJIBAKE_MARKER = /[锛銆鏄鏂囦欢澶缓绔缃鐨涓浜鍦鍜鐩]/

let gbkEncoder: Map<string, number[]> | null = null

const encoder = (): Map<string, number[]> => {
  if (gbkEncoder !== null) return gbkEncoder
  const decoder = new TextDecoder('gbk')
  const map = new Map<string, number[]>()
  for (let code = 0x20; code < 0x80; code += 1) map.set(String.fromCharCode(code), [code])
  for (let lead = 0x81; lead <= 0xfe; lead += 1) {
    for (let trail = 0x40; trail <= 0xfe; trail += 1) {
      if (trail === 0x7f) continue
      const char = decoder.decode(Uint8Array.of(lead, trail))
      if (char.length === 1 && char !== '\ufffd' && !map.has(char)) map.set(char, [lead, trail])
    }
  }
  gbkEncoder = map
  return map
}

/**
 * The original text, or `null` when this is not mojibake.
 *
 * Deliberately narrow: it only tries strings that contain a marker character, and it accepts the
 * result only when the reverse-mapped bytes are valid UTF-8. A normal Chinese title encoded to GBK
 * almost never forms valid UTF-8, so the false-positive path closes itself.
 */
const reverse = (text: string): string | null => {
  const map = encoder()
  const bytes: number[] = []
  for (const char of text) {
    const encoded = map.get(char)
    if (encoded === undefined) return null
    bytes.push(...encoded)
  }
  let decoded: string
  try {
    decoded = new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(bytes))
  } catch {
    return null
  }
  // `锟斤拷` is the other classic corruption: its GBK bytes are valid UTF-8 for U+FFFD. A title that
  // decodes to replacement characters has not been repaired, so this is not a result.
  if (decoded.includes('\ufffd')) return null
  return decoded === text ? null : decoded
}

/**
 * The original text, or `null` when this is not mojibake.
 *
 * Whole strings first. Real titles are sometimes partly corrupted - a mojibake prefix followed by a
 * readable suffix (`鏂板缓鏂囦欢澶是什么?_百度知道`) - because the bad bytes came from one field and the
 * rest of the title was concatenated normally. For those, the longest prefix that reverses cleanly is
 * repaired and the readable tail is kept.
 */
export const repairGarbledText = (text: string): string | null => {
  // ASCII cannot be mojibake through this path; everything else is worth the reverse attempt.
  if (text === '' || !/[^\x00-\x7f]/.test(text) || text.includes('\ufffd')) return null
  const whole = reverse(text)
  if (whole !== null) return whole
  for (let end = text.length - 1; end >= 2; end -= 1) {
    const prefix = reverse(text.slice(0, end))
    if (prefix === null) continue
    // A GBK pair can straddle the boundary between the corrupted field and the readable suffix; the
    // first character after a successful prefix is that broken half-pair. It cannot be decoded (its
    // partner byte is gone), so dropping it is the only repair that keeps the readable tail.
    const tail = text.slice(end)
    return prefix + (looksGarbled(tail.slice(0, 1)) ? tail.slice(1) : tail)
  }
  return null
}

/** Whether the text carries mojibake markers, whether or not the bytes can be recovered. */
export const looksGarbled = (text: string): boolean => MOJIBAKE_MARKER.test(text)
