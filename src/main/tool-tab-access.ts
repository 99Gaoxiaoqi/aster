/**
 * How each browser tool names the tab it touches.
 *
 * This is the one table the private-tab guard and its static gate share. `touchesTab` is a three-way
 * answer rather than two booleans: `byArg` resolves an optional or required `tabId`, `byDefault` is
 * the active tab with no argument of its own, and `none` is a tool that does not touch an existing
 * tab. A new case without a row is caught by the test, whether or not it touches a tab.
 *
 * `writes` is a separate dimension from `readsContent`, because "may touch this tab" and "may change
 * this tab" are different questions with different answers. `accessibleToCaller` admits the caller's
 * own tabs *and the user's active tab*, which is right for reading and wrong for acting: a click on
 * the page the person is looking at changes their tab, not the agent's. So a write row is refused
 * unless the caller is the tab's owner, and the guard asks `ownsTab` after the ordinary scope check.
 *
 * Every row states `writes` explicitly instead of letting it default to false: a default would make
 * "nobody decided" and "decided: read-only" the same value, and the next write tool would inherit it
 * silently.
 */
export type ToolTabAccess =
  | { readonly touchesTab: 'none'; readonly readsContent: false; readonly urlOnly: false; readonly writes: false }
  | {
      readonly touchesTab: 'byArg'
      readonly required: boolean
      readonly readsContent: boolean
      readonly urlOnly: boolean
      readonly writes: boolean
    }
  | {
      readonly touchesTab: 'byDefault'
      readonly readsContent: boolean
      readonly urlOnly: boolean
      readonly writes: boolean
    }

export const TOOL_TAB_ACCESS: Readonly<Record<string, ToolTabAccess>> = {
  // Not a display filter: the private rows are absent from the list so their titles cannot leak.
  list_tabs: { touchesTab: 'none', readsContent: false, urlOnly: false, writes: false },
  read_tab: { touchesTab: 'byArg', required: false, readsContent: true, urlOnly: false, writes: false },
  screenshot_tab: { touchesTab: 'byArg', required: false, readsContent: true, urlOnly: false, writes: false },
  open_tab: { touchesTab: 'none', readsContent: false, urlOnly: false, writes: false },
  navigate_tab: { touchesTab: 'byArg', required: true, readsContent: false, urlOnly: false, writes: false },
  close_tab: { touchesTab: 'byArg', required: true, readsContent: false, urlOnly: false, writes: false },
  list_media: { touchesTab: 'byArg', required: false, readsContent: true, urlOnly: false, writes: false },
  download_video: { touchesTab: 'byArg', required: false, readsContent: true, urlOnly: true, writes: false },
  media: { touchesTab: 'byArg', required: false, readsContent: true, urlOnly: false, writes: false },
  confirm_action: { touchesTab: 'byArg', required: false, readsContent: true, urlOnly: true, writes: false },
  // Network evidence is about one page's own requests, so it is read content like any other page read.
  // `writes: false` because reading a page's traffic does not change the page: `writes` is the act rule.
  network_start: { touchesTab: 'byArg', required: false, readsContent: true, urlOnly: false, writes: false },
  list_requests: { touchesTab: 'byArg', required: false, readsContent: true, urlOnly: false, writes: false },
  read_response: { touchesTab: 'byArg', required: false, readsContent: true, urlOnly: false, writes: false },

  // The interaction trio. `observe` and `expect` read the page; `act` is the only one that changes it, and
  // that is exactly what makes `writes` the dimension that matters here (C26): without it, act would
  // resolve to the person's active tab like read_tab does and click on it.
  observe: { touchesTab: 'byArg', required: false, readsContent: true, urlOnly: false, writes: false },
  act: { touchesTab: 'byArg', required: true, readsContent: true, urlOnly: false, writes: true },
  expect: { touchesTab: 'byArg', required: true, readsContent: true, urlOnly: false, writes: false }
  // `replay_skill` has no row on purpose: it is a child-side tool that never reaches the main dispatch. Each
  // step arrives as an ordinary `act` / `navigate_tab` call carrying its own tabId, so the write rule and the
  // ownership check that matter here are the ones those two rows already state.
}

/** Whether this tool changes what is on the tab rather than only reading it. */
export const writesTab = (access: ToolTabAccess): boolean => access.writes

/*
 * `confirm_action` keeps `writes: false` on purpose. It shows a card and returns the person's answer;
 * the write that follows is a separate call, and that call is the one that carries `writes: true` and
 * the token. Marking the card itself as a write would make the card require a token, which is the
 * question the card exists to ask.
 */

/** A tool that may resolve its target from the active tab when the caller omits `tabId`. */
export const resolvesFromActiveTab = (access: ToolTabAccess): boolean =>
  access.touchesTab === 'byDefault' || (access.touchesTab === 'byArg' && !access.required)
