/**
 * How each browser tool names the tab it touches.
 *
 * This is the one table the private-tab guard and its static gate share. `touchesTab` is a three-way
 * answer rather than two booleans: `byArg` resolves an optional or required `tabId`, `byDefault` is
 * the active tab with no argument of its own, and `none` is a tool that does not touch an existing
 * tab. A new case without a row is caught by the test, whether or not it touches a tab.
 */
export type ToolTabAccess =
  | { readonly touchesTab: 'none'; readonly readsContent: false }
  | { readonly touchesTab: 'byArg'; readonly required: boolean; readonly readsContent: boolean }
  | { readonly touchesTab: 'byDefault'; readonly readsContent: boolean }

export const TOOL_TAB_ACCESS: Readonly<Record<string, ToolTabAccess>> = {
  // Not a display filter: the private rows are absent from the list so their titles cannot leak.
  list_tabs: { touchesTab: 'none', readsContent: false },
  read_tab: { touchesTab: 'byArg', required: false, readsContent: true },
  screenshot_tab: { touchesTab: 'byArg', required: false, readsContent: true },
  open_tab: { touchesTab: 'none', readsContent: false },
  navigate_tab: { touchesTab: 'byArg', required: true, readsContent: false },
  close_tab: { touchesTab: 'byArg', required: true, readsContent: false },
  list_media: { touchesTab: 'byArg', required: false, readsContent: true },
  download_video: { touchesTab: 'byArg', required: false, readsContent: true },
  media: { touchesTab: 'byArg', required: false, readsContent: true },
  confirm_action: { touchesTab: 'byArg', required: false, readsContent: true }
}

/** A tool that may resolve its target from the active tab when the caller omits `tabId`. */
export const resolvesFromActiveTab = (access: ToolTabAccess): boolean =>
  access.touchesTab === 'byDefault' || (access.touchesTab === 'byArg' && !access.required)
