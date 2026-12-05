# Motion

One vocabulary for every state change in Aster. The rules are enforced by
`scripts/check-tokens.mjs` (the `motion-duration` and `motion-layout` rules) and
`tests/motion.test.ts`; the numbers are measured by `scripts/motion-probe.mjs`.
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
| A layer: dialog, Quick Look, agent panel | `motion-pop` / `motion-palette` / `motion-panel` + scrim fade | slow (260); a dialog is base |
| A menu or suggestion hanging from an anchor | `motion-drop` (4px down + fade) | fast |
| A notice or error line | `motion-fade` | fast |
| An icon replacing another (favicon over the owner dot) | `motion-fade`, keyed remount | fast |
| A toast leaving | `motion-toast-out` + `--motion-ease-in`, removed on `animationend` | fast |
| A message appended to a transcript already on screen | `message-enter` + `motion-rise` | base |
| A status dot working | opacity pulse | pulse |
| A value or a label changing in place | **none** — instant | — |
| A whole-surface switch (language, theme, page, tab view) | **none** — instant; a theme switch also suppresses transitions for two frames | — |

Entrances use no `animation-fill-mode`. With `forwards`/`both`, the final `transform: none` keeps
overriding the `:active` scale on every row and button the animation touched; without it, the
animation stops existing when it ends.

Two lists are gated by "what was already on screen", not by what is re-rendered:

- the sidebar's rows use `motion-live` + `@starting-style`, so the window's first paint does not
  animate fifty rows but a tab that joins later does;
- the transcript uses the arrival rule in `message-arrival.ts`: the first observation and every chat
  switch are history, and only ids appended afterward get `message-enter`. A restored conversation
  is not forty things that just happened.

A theme or accent change is not motion: `applyAppearance` sets `data-theme-switching` on `<html>`
around the palette writes and removes it after two animation frames, and the stylesheet disables
every transition while it is present. Otherwise the global control transitions would cross-fade the
whole window for 150ms.

## Reduced motion

`@media (prefers-reduced-motion: reduce)` collapses every transition and animation to
`--motion-off` with `!important`, including pseudo-elements. The end state is identical, and the
1ms duration still fires `transitionend`/`animationend`, which the toast's removal depends on.
Two exceptions are handled by hand:

- The quit prompt's fill is information (elapsed hold time), not decoration. It becomes a static
  wash at 40% instead of an animation.
- The running dot stops pulsing; its colour still says "running".

Quick Look reads `systemPreferences.getAnimationSettings().prefersReducedMotion` in main and uses
duration 0 for the card; the page-side scrim carries its own reduced-motion query because the
page, not the app, owns that animation.

## Interruption

- CSS transitions are inherently interruptible: a class that leaves mid-transition continues from
  the current computed value.
- Dragging and resizing follow the pointer. Nothing animates a reorder, a split or a window
  resize, because an animation there would lag behind the hand.
- Quick Look reads the card's current bounds at every step (`animate(from, to)`), so closing
  during the opening continues from where it is instead of jumping to the end.
- A second toast replaces the first in the same slot; the replaced row's exit is cancelled by id.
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
- `src/renderer/src/toast.tsx` — the one exit animation that needs a component to keep drawing; the
  predicates that scope it to one message live in `toast-model.ts`.
- `src/renderer/src/message-arrival.ts` — the transcript's history gate.
- `src/renderer/src/chrome.tsx` — `motion-live`: rows animate only after the sidebar's first paint,
  so opening the window does not animate fifty rows at once.
- `src/renderer/src/apply-appearance.ts` — `data-theme-switching`, which makes a theme swap instant.

## Verification

```sh
node scripts/check-tokens.mjs              # rules + the whole stylesheet
npm test                                   # motion contracts and the browser toast check
node scripts/motion-probe.mjs              # numbers, headless, 50 tabs + 500 rows
node scripts/motion-probe.mjs --check toast  # reduced-motion exit removes the toast (exit 1 if not)
node scripts/motion-probe.mjs --check theme  # the theme guard computes transitions to none (exit 1 if not)
```

Measured 2026-12-05, headless Chrome 143 (software compositing; a lower bound), 1280×900,
50 tab rows, 500-row list, real `styles.css`. The hover scenario moves a trusted pointer
(`Input.dispatchMouseEvent`) across the visible rows and finishes with one `.tab:hover` under it;
a class toggle would have exercised the declarations without the input path.

| Scenario | Frames | p50 | p95 | max | >20ms | >50ms | Long tasks |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 50 tabs entering | 48 | 16.7ms | 16.7ms | 16.8ms | 0 | 0 | 0 |
| real hover sweep across tabs | 178 | 16.7ms | 16.7ms | 16.8ms | 0 | 0 | 0 |
| 500-row scroll | 118 | 16.7ms | 16.8ms | 16.8ms | 0 | 0 | 0 |
| dialog open/close ×5 | 88 | 16.7ms | 16.8ms | 16.8ms | 0 | 0 | 0 |
| 40 messages entering | 48 | 16.7ms | 16.7ms | 16.7ms | 0 | 0 | 0 |
| reduced-motion entrance | 48 | 16.7ms | 16.7ms | 16.7ms | 0 | 0 | 0 |

Computed durations in the same run: a tab's `transform` `0.15s` and its `opacity` `0.18s`; the rest
of its colours `0.15s`; toast exit `0.12s`; running dot `1.6s`. The entrance is live, not merely
declared: a row measured between `0` and `0.4` opacity on the first frame after insertion (where the
transition had got to) and `opacity: 1` after 260ms. Under emulated reduced motion every duration
reports `0.001s`, and the `--check toast` run removed the toast 18ms after insertion via its
`animationend`.

What these numbers do and do not say: the rAF interval is pinned at 16.7ms by the headless
compositor, so the useful information is the absence of long tasks and of frames over 20ms while
the animations run, not GPU headroom. A real Electron window on the target machine is the final
check; it was deliberately not started in this lane.
