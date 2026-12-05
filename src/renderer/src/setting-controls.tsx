import type { ReactElement } from 'react'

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
  )
}
