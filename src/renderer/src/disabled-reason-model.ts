/**
 * How long a disabled control waits before it explains itself.
 *
 * Separate from the component so the constant can be checked without a DOM. Two seconds: a pointer
 * crossing a toolbar on its way somewhere else must not open a tooltip over the thing it is about to
 * press, but a person who has stopped on a grey control deserves an answer before they give up.
 */
export const DISABLED_HINT_MS = 2000
