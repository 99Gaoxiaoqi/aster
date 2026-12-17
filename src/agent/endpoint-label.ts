/** A configured provider URL's host, or a readable stand-in when it is not a URL. */
export function safeHost(input: string): string {
  try {
    return new URL(input).hostname
  } catch {
    return 'custom endpoint'
  }
}
