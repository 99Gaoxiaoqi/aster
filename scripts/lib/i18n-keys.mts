/**
 * The one scanner for "which catalog keys does this source ask for".
 *
 * Two consumers:
 *   tests/i18n-catalog.test.ts      imports it directly (tsc compiles it, like any other test import)
 *   scripts/i18n-head-audit.mjs     loads it through scripts/lib/load-i18n-keys.mjs, which transpiles
 *
 * It lives here rather than in src/ on purpose: nothing in the app uses it, and a scanner in the renderer
 * bundle would be dead weight that tree-shaking has to notice. Keeping one implementation matters more than
 * the location - it was written twice before, and the copy drifted within two hours; the gate was right and
 * the tool reported a phantom key from a comment. Two implementations of one rule always end the same way.
 */

/**
 * Removes comment-only lines and single-line block comments.
 *
 * The same rule the Chinese check uses: comments in this repo are deliberately prose, so counting them would
 * make the gate red forever. A comment cannot ask for a key at runtime.
 */
export const stripComments = (source: string): string =>
  source
    .split(/\r?\n/)
    .filter((line) => {
      const trimmed = line.trim()
      return !(trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*'))
    })
    .map((line) => line.replace(/\/\*[\s\S]*?\*\//g, ''))
    .join('\n')

/**
 * Every key a file asks for at runtime.
 *
 * The call must end right after the literal - `)` or `,` - so `t('some.' + variable)` is not counted. Counting
 * it added the *prefix* to the set: a phantom key named `some.` that no catalog can ever define.
 */
export const keysInSource = (source: string): string[] => {
  const keys: string[] = []
  const code = stripComments(source)
  for (const match of code.matchAll(/\bt\(\s*'([^']+)'\s*[),]/g)) keys.push(match[1] ?? '')
  for (const match of code.matchAll(/\bt\(\s*"([^"]+)"\s*[),]/g)) keys.push(match[1] ?? '')
  return keys.filter((key) => key !== '')
}
