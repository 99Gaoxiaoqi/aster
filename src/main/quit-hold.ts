/**
 * Warn Before Quitting, for the keyboard quit path.
 *
 * Ctrl+Q pressed shows "hold Ctrl+Q to quit"; held for about a second it quits; let go sooner and the
 * app stays. Quitting from the menu quits at once - a deliberate click is already a decision, while a
 * key is one keystroke away from a mistake.
 *
 * The state machine takes its clock and timers as dependencies so the hold can be tested without a
 * window or a second of real time. The caller feeds it key-downs and key-ups: Windows delivers a key-up,
 * so unlike the Mac version there is no need to infer the release from key repeat.
 */

/** Held this long, the quit goes ahead. */
export const QUIT_HOLD_MS = 1000

export interface QuitHoldDeps {
  /** Show or hide "hold to quit". */
  warn: (shown: boolean) => void
  quit: () => void
  setTimer: (run: () => void, ms: number) => unknown
  clearTimer: (timer: unknown) => void
}

export class QuitHold {
  private timer: unknown = null
  private held = false

  constructor(private readonly deps: QuitHoldDeps) {}

  get holding(): boolean {
    return this.held
  }

  /** A key-down of the quit key. A repeat while held does not restart the clock. */
  press(): void {
    if (this.held) return
    this.held = true
    this.deps.warn(true)
    this.timer = this.deps.setTimer(() => {
      this.timer = null
      this.held = false
      this.deps.warn(false)
      this.deps.quit()
    }, QUIT_HOLD_MS)
  }

  /** The key came up, or the window lost the keyboard: no quit, no warning. */
  release(): void {
    if (!this.held) return
    this.held = false
    if (this.timer !== null) this.deps.clearTimer(this.timer)
    this.timer = null
    this.deps.warn(false)
  }
}
