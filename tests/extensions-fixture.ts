/**
 * Ids for fake extension folders, by the same rule the browser uses for a folder without a key: the
 * path (or the key) hashed, the first 16 bytes written as a–p. Shared by the tests that need two
 * managers to agree about which extension a folder is.
 */
import { createHash } from 'node:crypto'

export const makeExtensionId = (path: string): string => {
  const hex = createHash('sha256').update(path).digest('hex').slice(0, 32)
  return [...hex].map((digit) => String.fromCharCode(97 + parseInt(digit, 16))).join('')
}
