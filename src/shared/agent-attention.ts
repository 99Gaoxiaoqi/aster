/**
 * When the agent's two system notifications are allowed, and what their second line says.
 *
 * A notification is an interruption, so the rules are narrow and testable: only when the window is
 * not in front, only for a run long enough that the person had walked away, and never with an Allow
 * button. The yes to a permission card stays on the card, where the whole request is visible.
 */
export const FINISHED_NOTIFY_MIN_MS = 20_000

/** Whether a "needs you" notification may be shown now. Supported, switched on, window in back. */
export function needsYouWanted(input: { supported: boolean; enabled: boolean; focused: boolean }): boolean {
  return input.supported && input.enabled && !input.focused
}

/** A finished run notifies only after it has been running long enough that waiting was a real cost. */
export function finishedWanted(input: { ms: number; supported: boolean; enabled: boolean; focused: boolean }): boolean {
  return input.ms >= FINISHED_NOTIFY_MIN_MS && needsYouWanted(input)
}

/** A reply's first sentence, as plain text, at most `max` characters. */
export function firstSentence(text: string, max = 180): string {
  const line =
    text
      .split('\n')
      .map((entry) => entry.replace(/^\s*(#+|>|[*-]|\d+\.)\s+/, '').replace(/[*_`[\]]/g, '').trim())
      .find((entry) => entry !== '') ?? ''
  const sentence = /^(.+?[.!?。！？])(\s|$)/.exec(line)?.[1] ?? line
  return sentence.length > max ? `${sentence.slice(0, max - 1)}…` : sentence
}
