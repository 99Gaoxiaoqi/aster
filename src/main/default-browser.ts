/**
 * "Is Aster the default browser?" - decided from registry text, without opening anything.
 *
 * Windows does not let an application make itself the default: it can only open Settings › Default apps
 * and then read back whether the user agreed. So the read is the decision, and it has two opposite ways
 * of being wrong:
 *
 *   saying yes when the user chose another browser - the next link opens somewhere else, and the setting
 *   looks like it silently did nothing;
 *
 *   saying no when Aster already is the default - the app keeps asking for something already done.
 *
 * Which is why `unknown` exists and is a real answer. A key that is missing, unreadable, or holds an
 * empty value is a question Windows did not answer, and turning that into `no` is the calm lie this
 * module is shaped to avoid.
 *
 * Pure on purpose: the registry read (`reg query`) and the Settings launch stay with the caller, so the
 * parsing and the judgement can be tested against the exact text Windows prints.
 */

export type DefaultBrowserAnswer = 'yes' | 'no' | 'unknown'

/**
 * Where Windows keeps a protocol's user choice.
 *
 * Not under `Software\Clients\` - that is the registration an installer writes, and it says what *can*
 * open a link, not what does.
 */
export const URL_ASSOCIATION_ROOT = 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\UrlAssociations'

/**
 * The keys to read, in order: newer Windows 11 mirrors the choice under `UserChoiceLatest`, and it wins
 * where it exists. Reading only `UserChoice` there is not an error, just an older answer - which on a
 * machine the user changed once is the wrong one.
 */
export const userChoiceKeys = (protocol: 'http' | 'https' = 'https'): readonly string[] => [
  `${URL_ASSOCIATION_ROOT}\\${protocol}\\UserChoiceLatest`,
  `${URL_ASSOCIATION_ROOT}\\${protocol}\\UserChoice`
]

/** The value line of `reg query` output: name, type, then the value, separated by any run of whitespace. */
const VALUE_LINE = /^\s*ProgId\s+REG_SZ\s?(.*)$/i

/**
 * The ProgId out of `reg query ... /v ProgId` output, or null when the output does not carry one.
 *
 * The shape it has to survive is Windows' own: a blank line, the key header, a tab-indented value line,
 * CRLF line endings - and on failure a key-not-found error on stderr with nothing on stdout. So the
 * parse looks for the value line and ignores everything else, rather than reading by line position: a
 * positional reader breaks on the first extra blank line and then reports "no browser is default".
 */
export const parseUserChoice = (regQueryOutput: string): string | null => {
  for (const line of regQueryOutput.split(/\r?\n/)) {
    const match = VALUE_LINE.exec(line.trimEnd())
    if (match === null) continue
    const value = (match[1] ?? '').trim()
    // A key that exists with an empty value is not a choice; it is a Windows state this module has no
    // business interpreting either way.
    return value === '' ? null : value
  }
  return null
}

/**
 * Whether `progId` owns the association that `registryValue` reports.
 *
 * `registryValue` is the ProgId already read from the registry (`null` when the read failed), not the
 * key's name: keeping the I/O out of the decision is what lets this be a pure function.
 *
 * ProgIds are case-insensitive - `AsterHTML` and `asterhtml` are the same association to Windows - so
 * the comparison is too. A blank `progId` is unknown rather than "no": the app cannot tell what it is
 * registered as, which is a registration bug, not a user preference.
 */
export const isDefaultBrowser = (progId: string, registryValue: string | null): DefaultBrowserAnswer => {
  const ours = progId.trim()
  if (ours === '') return 'unknown'
  if (registryValue === null) return 'unknown'
  const chosen = registryValue.trim()
  if (chosen === '') return 'unknown'
  return chosen.toLowerCase() === ours.toLowerCase() ? 'yes' : 'no'
}
