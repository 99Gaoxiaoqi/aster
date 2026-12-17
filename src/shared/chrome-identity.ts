/** The argv prefix carrying the locale's language tags into frame preloads. */
export const CHROME_IDENTITY_LANGUAGES_ARG = '--aster-identity-languages='

/** Read the locale's tag list from the arguments passed to the renderer process. */
export const chromeIdentityLanguagesFromArgv = (argv: readonly string[]): string[] => {
  const found = argv.find((arg) => arg.startsWith(CHROME_IDENTITY_LANGUAGES_ARG))
  if (found === undefined) return []
  return found
    .slice(CHROME_IDENTITY_LANGUAGES_ARG.length)
    .split(',')
    .map((tag) => tag.trim())
    .filter((tag) => tag.length > 0)
}

/** The argv list a tab view passes to make the frame preload report these tags. */
export const chromeIdentityArguments = (tags: readonly string[]): string[] => {
  const clean = tags.filter((tag) => typeof tag === 'string' && tag.length > 0)
  return clean.length === 0 ? [] : [`${CHROME_IDENTITY_LANGUAGES_ARG}${clean.join(',')}`]
}
