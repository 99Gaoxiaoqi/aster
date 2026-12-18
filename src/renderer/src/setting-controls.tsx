import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { useExitPresence } from './use-exit-presence'

/**
 * A switch, for a setting with two states.
 *
 * The settings surface already had switches drawn nowhere and booleans written as two-entry selects
 * ("开/关"), which reads as a choice between two named things rather than the state of one thing.
 * The state is the shape of the control here, so there is no On/Off copy to keep in step.
 *
 * `role="switch"` plus `aria-checked` is what makes it one control to a screen reader; the label is a
 * requirement rather than an option, because a bare switch in a row whose label is a sibling `span`
 * has no accessible name.
 */
export function Toggle(props: {
  label: string
  checked: boolean
  disabled?: boolean
  onChange: (next: boolean) => void
}): ReactElement {
  return (
    <span className="switch-hit">
      <button
        aria-checked={props.checked}
        aria-label={props.label}
        className={`switch${props.checked ? ' on' : ''}`}
        disabled={props.disabled}
        onClick={() => props.onChange(!props.checked)}
        role="switch"
        type="button"
      >
        <span className="switch-knob" />
      </button>
    </span>
  )
}

/**
 * "Saved" belongs to the moment that saved, not to the pane.
 *
 * A boolean that stays true says "saved" forever, including after the next edit was typed and not
 * written - the one sentence in a settings pane that must be true. The owner passes the time of the
 * write instead; this component shows the line, retires it after two seconds, and plays the same
 * fast-fade entrance every other notice in the app uses. The exit goes through the one presence
 * hook, so reduced motion and a surface closed mid-fade take the same path.
 */
export function SavedNotice(props: {
  at: number
  text: string
  /** Inline when the notice sits in an actions row next to the button that saved. */
  inline?: boolean
}): ReactElement | null {
  const [shown, setShown] = useState(false)
  // Stable, or `requestExit` changes identity on every render and the timer below re-arms forever.
  const hide = useCallback(() => setShown(false), [])
  const { leaving, requestExit, onAnimationEnd } = useExitPresence<HTMLElement>(hide, 80, props.at)

  useEffect(() => {
    if (props.at <= 0) return
    setShown(true)
    const timer = window.setTimeout(requestExit, 2200)
    return () => window.clearTimeout(timer)
  }, [props.at, requestExit])

  if (!shown) return null
  const className = `settings-saved${props.inline === true ? ' inline' : ''}${leaving ? ' leaving' : ''}`
  if (props.inline === true) {
    return (
      <span className={className} onAnimationEnd={onAnimationEnd} role="status">
        {props.text}
      </span>
    )
  }
  return (
    <p className={className} onAnimationEnd={onAnimationEnd} role="status">
      {props.text}
    </p>
  )
}
