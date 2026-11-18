/**
 * First run: the three steps somebody sees on a profile that has never been answered.
 *
 * This is the shell. The steps, the copy and the interaction belong to the lane that owns the import work -
 * the point of landing the shell first is that the mount point, the setting and the "an upgrade is not a first
 * run" rule are decided in one place instead of being rediscovered at wiring time.
 *
 * What is decided here and should not be re-decided:
 *
 *   It renders over the shell, not inside the settings dialog: somebody who has never used this browser has no
 *   reason to know where settings live.
 *
 *   Skipping is a first-class answer. A wizard that must be completed is a hostage situation, and the import it
 *   offers is a convenience, not a requirement.
 *
 *   Answering it means writing `firstRunDone: true` - whatever the answers were. "Asked and declined" and
 *   "never asked" are different states, and only one of them should show this again.
 */
import type { ReactElement } from 'react'

export const FirstRunWizard = (): ReactElement | null => {
  // The shell: no steps yet, nothing shown, so a build with this file in it behaves exactly as before it was
  // added. The lane that owns the import replaces the body.
  return null
}
