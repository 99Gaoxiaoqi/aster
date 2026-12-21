/**
 * What a key press in the composer means.
 *
 * Kept out of the component so the rule can be tested on its own: a textarea inside an IME composition
 * receives Enter to confirm the candidate, not to send the message. Forwarding that press to `submit`
 * sends the pinyin letters, or half a sentence, before the person is done typing. Chromium reports the
 * composing press with `isComposing`; some Windows input methods report the confirming press with the
 * legacy `keyCode` 229 after the composition has already ended, so both are checked.
 */
export interface ComposerKeyLike {
  readonly key: string
  readonly shiftKey: boolean
  readonly altKey: boolean
  readonly keyCode: number
  readonly nativeEvent: { readonly isComposing: boolean }
}

export type ComposerKeyIntent = 'send' | 'followUp' | null

/**
 * Enter sends, Alt+Enter asks to follow up, Shift+Enter keeps a newline.
 * Nothing while an input method is composing - the key belongs to the candidate window.
 */
export const composerKeyIntent = (event: ComposerKeyLike): ComposerKeyIntent => {
  if (event.key !== 'Enter' || event.shiftKey) return null
  if (event.nativeEvent.isComposing || event.keyCode === 229) return null
  return event.altKey ? 'followUp' : 'send'
}
