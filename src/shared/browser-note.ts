/**
 * A browser decision the agent made on its own tab, kept as a visible transcript note.
 *
 * The note is data, not a sentence: the transcript stores it on an assistant row with
 * `kind: 'browser-note'` and the renderer chooses the words for the window's language. The row is
 * skipped when the conversation is projected back to model wire messages, so the model reads the
 * page and the tool result rather than its own automation note.
 */
export type BrowserNote =
  | {
      readonly kind: 'dialog'
      readonly type: string
      readonly decision: 'accepted' | 'dismissed'
      readonly message: string
      readonly url?: string
    }
  | {
      readonly kind: 'permission'
      readonly origin: string
      readonly permission: string
      readonly decision: 'allowed' | 'denied'
      readonly remembered: boolean
    }
