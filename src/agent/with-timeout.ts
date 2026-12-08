/**
 * A wait with an end.
 *
 * The background writer is one model turn behind an IPC handler: when the provider stops answering, the
 * promise never settles, and the card that asked for it stays on "writing" with a disabled button. That
 * looks exactly like work in progress, so nobody knows to retry - and the only exit was reloading the
 * window. This makes "the answer never came" a value the caller can branch on.
 *
 * The abort is the caller's, not this module's: it owns the request that should stop paying for tokens.
 * `onTimeout` is where it hands that over, so a deadline is one timer rather than two racing ones.
 */
export class TimeoutError extends Error {
  constructor(
    readonly milliseconds: number,
    message: string
  ) {
    super(message)
    this.name = 'TimeoutError'
  }
}

export const withTimeout = <T>(
  work: Promise<T>,
  ms: number,
  message: string,
  onTimeout?: () => void
): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => {
      onTimeout?.()
      reject(new TimeoutError(ms, message))
    }, ms)
  })
  // `race` subscribes to both sides, so a late rejection of either is never unhandled; the deadline's
  // timer is cleared in `finally` so a finished wait leaves nothing behind to fire.
  return Promise.race([work, deadline]).finally(() => clearTimeout(timer))
}
