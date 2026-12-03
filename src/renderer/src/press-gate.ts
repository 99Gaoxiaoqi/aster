/**
 * The synchronous half of "one press per piece of work".
 *
 * A button whose handler awaits a save, a send or an install can receive a second press before the
 * first has answered: the state that would disable it has not been rendered yet, and the work then
 * runs twice. This gate is consulted before any effect starts, which is the only moment that is
 * still synchronous with both presses.
 *
 * Kept free of React so a node test can hold it still; `usePendingAction` adds the drawing.
 */
export interface PressGate {
  take: () => boolean
  release: () => void
}

export const createPressGate = (): PressGate => {
  let held = false
  return {
    take: () => {
      if (held) return false
      held = true
      return true
    },
    release: () => {
      held = false
    }
  }
}
