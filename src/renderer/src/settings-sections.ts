/**
 * The settings pane list's two decisions, kept out of the component so they can be exercised
 * without a window: which panes a search leaves, and which one is open.
 *
 * Both were inline in the surface first. A search that hides the pane you were reading has one
 * correct answer - open the first pane that still matches - and an empty result has another -
 * show nothing rather than the pane the search just said does not exist. Those are rules, not
 * rendering, and a rule buried in JSX is one nobody can test.
 */

export interface SettingsSectionMeta {
  readonly id: string
}

/**
 * Panes matching a query. `textOf` is every word the caller wants searched for one pane, already in
 * the interface's language: its label and the catalog key that lists what the pane holds, so "keys"
 * finds 快捷键 and "快捷键" finds it too. An empty query leaves the list as it is.
 */
export const matchSettingsSections = <S extends SettingsSectionMeta>(
  sections: readonly S[],
  query: string,
  textOf: (section: S) => string
): readonly S[] => {
  const needle = query.trim().toLocaleLowerCase()
  if (needle === '') return sections
  return sections.filter((section) => textOf(section).toLocaleLowerCase().includes(needle))
}

/**
 * Which pane is shown: the chosen one when the search left it, otherwise the first that is left,
 * or null when nothing is.
 *
 * The alternative - keeping the chosen pane regardless of the filter - shows a pane while the list
 * beside it says it is not there, and the person has no way to tell which of the two is lying.
 */
export const resolveSettingsSection = <S extends SettingsSectionMeta>(
  shown: readonly S[],
  chosen: string
): string | null =>
  shown.some((section) => section.id === chosen) ? chosen : (shown[0]?.id ?? null)
