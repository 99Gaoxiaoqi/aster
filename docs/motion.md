# Motion

One vocabulary for every state change in Aster. The rules are enforced by
`scripts/check-tokens.mjs` (the `motion-duration` and `motion-layout` rules) and
`tests/motion.test.ts`; the numbers are measured and gated by `scripts/motion-probe.mjs`.
The audit that produced this contract is `docs/motion-audit.md`.

## The question

A state change is not decoration. Every appearance, disappearance, move, resize, content swap,
icon swap, number change, press, hover, load, completion and failure asks one question:

> Does the person looking understand what just happened?

If the answer is "they see the end state and nothing else", the change is either instant
*because instant is correct* (text, numbers, the page under a tab) or it needs motion that says
where the thing came from and where it went. There is no third category.

## Tokens

Defined in `src/renderer/src/styles.css` (`:root`) and mirrored for main-process animation and
for the pages that do not load that stylesheet (`src/shared/motion.ts`). The stylesheet and
`MOTION_MS` are compared by a test; neither may drift alone.

| Token | Value | Use |
| --- | --- | --- |
| `--motion-instant` | 80ms | A press going down. The one change that must feel immediate. |
| `--motion-fast` | 120ms | A small state leaving; an icon swapping; an error appearing; a menu. |
| `--motion-hover` | 150ms | Hover colour/border/background, and the press coming back up. |
| `--motion-base` | 180ms | Something arriving or changing in place: rows, messages, panels, a dialog. |
| `--motion-slow` | 260ms | A layer arriving over the window: palette, Quick Look, the agent panel. |
| `--motion-hold` | 1000ms | Only the quit prompt's fill. Equal to `QUIT_HOLD_MS`; a test holds the two together. |
| `--motion-pulse` | 1600ms | Only the running-agent dot. A status loop, not a transition. |
| `--motion-off` | 1ms | The reduced-motion floor. Not `0s`: end events must still fire. |
| `--motion-ease` | `cubic-bezier(0.2, 0.8, 0.2, 1)` | Standard. Decelerates into place. |
| `--motion-ease-in` | `cubic-bezier(0.4, 0, 1, 1)` | A thing leaving. Accelerates away; it is not asking to be read. |

Why five durations and not three: 80 and 150 are the project's existing press standard (in
fast, back slow); 120 is the exit/micro tier; 180 is the default; 260 is a layer. Collapsing
120 into 150 would make exits as slow as hovers; collapsing 150 into 120 would change the
standard every control already uses. The audit is where each change was assigned.

## Which token for which change

| Kind of change | Pattern | Token |
| --- | --- | --- |
| Press down / release | `transform: scale(.97)` → none | instant in, hover out |
| Hover / focus colour, border, background | colour transition | hover |
| A pressable row appearing in a list (tab, pin, setting row) | `@starting-style` + transition (4px from the list edge + fade) | transform 150ms, fade 180ms |
| A block appearing in a transcript or panel (message, card, queue item) | `motion-rise` (6px up + fade) | base |
| A layer: dialog, Quick Look, agent panel | `motion-pop` / `motion-panel` | slow (260); a dialog is base |
| A surface that replaces the native page (settings, command palette) | **no entrance** — paint at full opacity; keep the `.leaving` exit | — |
| A menu or suggestion hanging from an anchor | `motion-drop` (4px down + fade) | fast |
| A notice or error line | `motion-fade` | fast |
| An icon replacing another (favicon over the owner dot) | `motion-fade`, keyed remount | fast |
| A toast entering / leaving | transition on `opacity` + `transform`; `.leaving` retargets, removed on `transitionend` | base in, fast + `--motion-ease-in` out |
| A message appended to a transcript already on screen | `message-enter` + `motion-rise` | base |
| A status dot working | opacity pulse | pulse |
| A value or a label changing in place | **none** — instant | — |
| A whole-surface switch (language, theme, page, tab view) | **none** — instant; a theme switch also suppresses transitions for two frames | — |

Entrances use no `animation-fill-mode`. With `forwards`/`both`, the final `transform: none` keeps
overriding the `:active` scale on every row and button the animation touched; without it, the
animation stops existing when it ends.

A surface that replaces the native page is not an arrival over readable content. Settings and the
command palette are inserted while the page view is still visible; a CSS animation is pending on
that insertion frame, so the base style paints at opacity 1 for a frame before the keyframes start
at 0. The user sees the page leave, the surface flash, and only then the fade. These surfaces
therefore have no entrance and paint at full opacity immediately. The native page is hidden only
after `screen-ready.ts` has given the surface two painted frames (with a timer fallback for a
window that delivers none); the gate is armed from a layout effect so the scheduler cannot defer its
start. On close the owner flag clears first, so the native page returns on the
same frame and covers the exit; the `80ms` / `120ms` `.leaving` animations remain. Small dialogs
that float over a still-visible page keep their entrance.

Three surfaces are gated by "what was already on screen", not by what is re-rendered:

- the sidebar's rows use `motion-live` + `@starting-style`, so the window's first paint does not
  animate fifty rows but a tab that joins later does;
- the settings dialog puts the same `motion-live` on its root, so its permission/extension/profile/
  market rows open in place and only a row added afterwards arrives;
- the transcript uses the arrival rule in `message-arrival.ts`: the first observation and every chat
  switch are history, and only ids appended afterward get `message-enter`. A restored conversation
  is not forty things that just happened.

`useMotionLive()` (motion-live.ts) supplies the class one frame after the first paint. `@starting-style`
applies only as an element is inserted, so adding the class to an existing list cannot replay it.

A theme or accent change is not motion: `applyAppearance` sets `data-theme-switching` on `<html>`
around the palette writes and removes it after two animation frames, and the stylesheet disables
every transition while it is present. Otherwise the global control transitions on buttons, the
address field, status dots and new-tab rows would cross-fade the whole window for 150ms.

## Reduced motion

`@media (prefers-reduced-motion: reduce)` collapses every transition and animation to
`--motion-off` with `!important`, including pseudo-elements. The end state is identical, and the
1ms duration still fires `transitionend`, which the toast's removal depends on.
The block is deliberately **last** in the stylesheet: `animation: none` written before the base
rules would be overwritten by a later `animation: quit-hold …`, so the two exceptions would be dead
rules. They also carry `!important`:

- The quit prompt's fill is information (elapsed hold time), not decoration. It becomes a static
  wash at 40% instead of an animation.
- The running dot stops pulsing; its colour still says "running".

`node scripts/motion-probe.mjs --check reduced` asserts the computed values, not the text: both
`animation-name`s are `none` and every collapsed duration is `0.001s`.

Quick Look reads `systemPreferences.getAnimationSettings().prefersReducedMotion` in main and uses
duration 0 for the card; the page-side scrim carries its own reduced-motion query because the
page, not the app, owns that animation.

## Interruption

- CSS transitions are inherently interruptible: a class that leaves mid-transition continues from
  the current computed value.
- The toast is a transition for exactly this reason. A second keyframe animation replacing the
  entrance would restart from the underlying style (fully visible) and jump before fading; a
  transition retargets from the value on screen. A leave requested before any value exists falls
  back to a timer after `TOAST_EXIT_FALLBACK_MS`.
- Dragging and resizing follow the pointer. Nothing animates a reorder, a split or a window
  resize, because an animation there would lag behind the hand.
- Quick Look reads the card's current bounds at every step and stops the previous interval before
  starting the next; each step also carries a generation, so a close during the opening cannot
  leave two intervals fighting over `setBounds`.
- A second toast replaces the first in the same slot; the exit belongs to the old id, and the
  entered id cannot dismiss the new message.
- Entering the same menu again is a new mount; the old one is already gone.

## Forbidden

Checked by the gate, not by review:

1. **A duration written inline.** `transition: opacity 200ms` is red; use `var(--motion-*)`.
2. **A layout property in a transition, `will-change`, or keyframe.** `width`, `height`, `top`,
   `left`, `right`, `bottom`, `inset*`, `margin*`, `padding*`, `gap*`, `font-size`, `line-height`,
   `flex-basis`, grid templates, and `all`.
3. **`--motion-hold` / `--motion-pulse` on a transition.** They belong to an animation only.
4. **Animating text, numbers, or the whole theme.** They change instantly; a tween would make a
   fast interface wait for decoration.
5. **`animation-fill-mode: both` (or `forwards`) on an interactive element's entrance.** It pins
   `transform` and kills the press scale.
6. **A second motion vocabulary.** A component does not get its own duration because its change
   feels special; the audit adds a row or the change does not need motion.

## Where the motion lives

- `src/renderer/src/styles.css` — the vocabulary, the reduced-motion block, and all shell motion.
- `src/shared/motion.ts` — `MOTION_MS` and `motionDuration(step, reduced)`; the internal pages that
  do not load the renderer stylesheet repeat the tokens in their own `<style>` blocks, and
  `tests/motion.test.ts` keeps every copy equal.
- `src/main/quick-look-view.ts` — the native card's bounds animation, the page scrim fade, and the
  phase rules that make closing during opening win (`src/shared/quick-look.ts`).
- `src/renderer/src/toast.tsx` — the toast's transition and its `transitionend` removal; the
  predicates that scope the exit to one message live in `toast-model.ts`.
- `src/renderer/src/message-arrival.ts` — the transcript's history gate.
- `src/renderer/src/motion-live.ts` — the one-frame gate used by the sidebar and the settings
  dialog; `chrome.tsx` and `settings.tsx` apply it.
- `src/renderer/src/screen-ready.ts` — the two-painted-frames gate (and timer fallback) that lets a
  page-replacing surface become opaque before the native page view is hidden.
- `src/renderer/src/apply-appearance.ts` — `data-theme-switching`, which makes a theme swap instant.

## Verification

```sh
node scripts/check-tokens.mjs                # rules + the whole stylesheet
npm test                                     # motion contracts and all four browser checks
node scripts/motion-probe.mjs                # gate: exits 1 when p95/long-task limits are crossed
node scripts/motion-probe.mjs --json         # the same numbers plus thresholds and failures
node scripts/motion-probe.mjs --check toast  # early exit interpolates; reduced motion still removes it
node scripts/motion-probe.mjs --check theme  # the theme guard computes four surfaces to none
node scripts/motion-probe.mjs --check reduced # the two exceptions are off; the floor is 0.001s
```

The probe is a gate, not a printout: a run fails when any scenario has p95 above 20ms, more than 5%
of frames over 20ms, or a long task. `tests/motion-gates.test.ts` runs it plus the three `--check`
modes inside `npm test`, so a regression fails the suite even when nobody reads the table.

Measured 2026-12-05, headless Chrome 143 (software compositing; a lower bound), 1280×900,
50 tab rows, 500-row list, real `styles.css`. The hover scenario moves a trusted pointer
(`Input.dispatchMouseEvent`) across the visible rows and finishes with one `.tab:hover` under it;
a class toggle would have exercised the declarations without the input path.

| Scenario | Frames | p50 | p95 | max | >20ms | >50ms | Long tasks |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 50 tabs entering | 48 | 16.7ms | 16.8ms | 16.8ms | 0 | 0 | 0 |
| real hover sweep across tabs | 180 | 16.7ms | 16.8ms | 16.8ms | 0 | 0 | 0 |
| 500-row scroll | 118 | 16.7ms | 16.8ms | 16.8ms | 0 | 0 | 0 |
| dialog open/close ×5 | 88 | 16.7ms | 16.7ms | 16.8ms | 0 | 0 | 0 |
| 40 messages entering | 48 | 16.7ms | 16.8ms | 16.8ms | 0 | 0 | 0 |
| reduced-motion entrance | 48 | 16.7ms | 16.8ms | 16.8ms | 0 | 0 | 0 |

Computed durations in the same run: a tab's `transform` `0.15s` and its `opacity` `0.18s`; the rest
of its colours `0.15s`; running dot `1.6s`. A toast's entrance and exit are transitions (its
`animation-duration` is therefore `0s`); the exit rule is `0.12s` on `opacity` with
`--motion-ease-in`. The entrance is live, not merely declared: a row measured between `0` and `0.4`
opacity on the first frame after insertion and `opacity: 1` after 260ms. Under emulated reduced
motion every duration reports `0.001s`; the `--check toast` run removed the toast within two frames
(46ms) and, with motion on, retargeted an exit requested at opacity `0.37` to `0.30` instead of
jumping to `1`.

What these numbers do and do not say: the rAF interval is pinned at 16.7ms by the headless
compositor, so the useful information is the absence of long tasks and of frames over 20ms while
the animations run, not GPU headroom. A real Electron window on the target machine is the final
check; it was deliberately not started in this lane.
