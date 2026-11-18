/**
 * Whether the first-run wizard should appear.
 *
 * Kept out of the component so the decision can be tested without a renderer: the three inputs have three
 * different reasons, and getting one of them wrong is invisible on screen (the wizard simply never appears, or
 * appears every launch).
 *
 *   `false` - a profile that has never been asked. Only a fresh install writes `false`: the settings store
 *   records `true` for anyone whose settings predate the field, so an upgrade is not a first run.
 *
 *   `true` - already answered. Declining counts: "asked, no thanks" is an answer.
 *
 *   `null` - the store reported nothing, which it does before it has been built. Hide: answering could not be
 *   recorded either, so showing it would ask the same question on every launch.
 */
export const shouldShowFirstRun = (firstRunDone: boolean | null): boolean => firstRunDone === false
