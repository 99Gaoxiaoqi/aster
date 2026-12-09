/**
 * What the sidebar toolbar is allowed to remember.
 *
 * Four facts used to live in the renderer alone: how many buttons fit, which ids are on the bar for
 * everyone, which ids are therefore not pins, and what a fresh profile starts with. As soon as the
 * pinned list is stored in main, a second copy of those facts would exist on the other side of the IPC
 * boundary - and the copy that goes stale is always the one nobody is looking at. So they live here,
 * in the shared layer, and both sides read them.
 */

/** How many buttons the bar can hold. Beyond this they stop being reachable, not just crowded. */
export const TOOLBAR_LIMIT = 12

/**
 * What a profile starts with, before anything has been saved.
 *
 * This is schema, not presentation: "the bar starts with settings pinned" is a fact about the stored
 * list, so it belongs next to the list rather than in the component that happens to draw it first.
 * New-tab is deliberately absent - the bar already ends with a "new tab" button and each group header
 * carries a "+", so a third plus read as a duplicate rather than a shortcut.
 */
export const DEFAULT_TOOLBAR_PINS: readonly string[] = ['settings:open']

/**
 * The two buttons that are not pins: they sit at the front of the bar, always, in this order.
 *
 * They are actions - pressing one still goes through the command palette's dispatcher, so the toolbar
 * holds no address of its own - but they are not *pinnable*: they are already on the bar, so listing
 * them in the "+" menu would be an invitation to add a second copy of a button that is right there.
 * The same rule is why the store drops these ids from anything it is asked to save: profiles written
 * before this change pinned `history:open`, and the result was two history icons side by side.
 */
export const FIXED_TOOLBAR_ENTRIES = [
  { id: 'skills:open', labelKey: 'chrome.skills' },
  { id: 'history:open', labelKey: 'chrome.history' }
] as const

export type FixedToolbarId = (typeof FIXED_TOOLBAR_ENTRIES)[number]['id']

/** The same pair as a set, for the two filters that ask "is this one of them?". */
export const FIXED_TOOLBAR_IDS: ReadonlySet<string> = new Set(FIXED_TOOLBAR_ENTRIES.map((entry) => entry.id))
