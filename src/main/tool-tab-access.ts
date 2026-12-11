/**
 * How each browser tool names the tab it touches.
 *
 * This is the one table the private-tab guard and its static gate share. `touchesTab` is a three-way
 * answer rather than two booleans: `byArg` resolves an optional or required `tabId`, `byDefault` is
 * the active tab with no argument of its own, and `none` is a tool that does not touch an existing
 * tab. A new case without a row is caught by the test, whether or not it touches a tab.
 */
export type ToolTabAccess =
  | { readonly touchesTab: 'none'; readonly readsContent: false; readonly urlOnly: false }
  | {
      readonly touchesTab: 'byArg'
      readonly required: boolean
      readonly readsContent: boolean
      readonly urlOnly: boolean
    }
  | { readonly touchesTab: 'byDefault'; readonly readsContent: boolean; readonly urlOnly: boolean }

export const TOOL_TAB_ACCESS: Readonly<Record<string, ToolTabAccess>> = {
  // Not a display filter: the private rows are absent from the list so their titles cannot leak.
  list_tabs: { touchesTab: 'none', readsContent: false, urlOnly: false },
  read_tab: { touchesTab: 'byArg', required: false, readsContent: true, urlOnly: false },
  screenshot_tab: { touchesTab: 'byArg', required: false, readsContent: true, urlOnly: false },
  open_tab: { touchesTab: 'none', readsContent: false, urlOnly: false },
  navigate_tab: { touchesTab: 'byArg', required: true, readsContent: false, urlOnly: false },
  close_tab: { touchesTab: 'byArg', required: true, readsContent: false, urlOnly: false },
  list_media: { touchesTab: 'byArg', required: false, readsContent: true, urlOnly: false },
  download_video: { touchesTab: 'byArg', required: false, readsContent: true, urlOnly: true },
  media: { touchesTab: 'byArg', required: false, readsContent: true, urlOnly: false },
  confirm_action: { touchesTab: 'byArg', required: false, readsContent: true, urlOnly: true },
  // Network evidence is about one page's own requests, so it is read content like any other page read.
  network_start: { touchesTab: 'byArg', required: false, readsContent: true, urlOnly: false },
  list_requests: { touchesTab: 'byArg', required: false, readsContent: true, urlOnly: false },
  read_response: { touchesTab: 'byArg', required: false, readsContent: true, urlOnly: false }
}

/** A tool that may resolve its target from the active tab when the caller omits `tabId`. */
export const resolvesFromActiveTab = (access: ToolTabAccess): boolean =>
  access.touchesTab === 'byDefault' || (access.touchesTab === 'byArg' && !access.required)
