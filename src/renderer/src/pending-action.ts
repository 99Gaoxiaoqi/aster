/**
 * One press per piece of work.
 *
 * A button whose handler awaits a save, a send or an install can receive a second press before the first
 * has answered: the state that would disable it has not been rendered yet, and the work then runs twice.
 * A ref closes that window; the state is what draws the control as busy.
 *
 * The gate is a ref rather than the state alone on purpose. React batches a click's state update into the
 * next render, and a double-click's second press arrives as another task - usually after that render, but
 * not always: a blocked main process can delay painting while input keeps coming. The ref has already
 * changed by the time the handler returns.
 */
import { useCallback, useRef, useState } from 'react'

import { createPressGate, type PressGate } from './press-gate'

export function usePendingAction(): [boolean, (work: () => void | Promise<void>) => void] {
  const [pending, setPending] = useState(false)
  const gate = useRef<PressGate | null>(null)
  gate.current ??= createPressGate()

  const run = useCallback((work: () => void | Promise<void>) => {
    if (!gate.current?.take()) return
    setPending(true)
    void Promise.resolve()
      .then(work)
      .finally(() => {
        gate.current?.release()
        setPending(false)
      })
  }, [])

  return [pending, run]
}
