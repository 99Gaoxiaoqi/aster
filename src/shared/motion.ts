/**
 * One motion vocabulary, in the two places that cannot import each other.
 *
 * The stylesheet is the vocabulary's home: `--motion-instant` … `--motion-slow` are defined in
 * `styles.css`, and CSS transitions and animations name them rather than writing a duration. But two
 * surfaces are driven from the main process, where there is no CSS: the Quick Look card steps its
 * native view's bounds, and a reduced-motion check has to happen before the first step. Those numbers
 * must be the same ones the stylesheet uses, or the card and the dialog it resembles would move on two
 * different clocks.
 *
 * So the numbers live here, `MOTION_MS`, and `tests/motion.test.ts` reads the stylesheet's tokens back
 * and fails if the two drift. This mirrors how `--panel-radius` and `PANEL_RADIUS` are held together.
 *
 * The tiers, and what each is for (docs/motion.md has the full table):
 *
 *   instant 80   a press going down; the one change that must feel immediate
 *   fast 120     a state leaving, an icon swapping, an error appearing
 *   hover 150    hover colour and the press coming back up - the spec this project already had
 *   base 180     something arriving or changing in place: rows, messages, panels
 *   slow 260     a layer arriving over the window: dialog, palette, Quick Look, agent panel
 *
 * Nothing here is decoration: a duration is chosen by what the change has to explain, not by taste.
 */

export const MOTION_MS = {
  instant: 80,
  fast: 120,
  hover: 150,
  base: 180,
  slow: 260
} as const

export type MotionStep = keyof typeof MOTION_MS

/**
 * A duration for a JS-driven animation, and zero when the system asks for reduced motion.
 *
 * Zero, not "very short": the card then takes its final bounds on the next frame, which is the honest
 * version of "no animation" - there is no half-step left over to look like a stutter.
 */
export const motionDuration = (step: MotionStep, reduced: boolean): number =>
  reduced ? 0 : MOTION_MS[step]
