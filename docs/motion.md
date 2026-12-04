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
| A pressable row appearing in a list (tab, pin, setting row) | `@starting-style` + transition (4px from the list edge + fade) | base |
| A block appearing in a transcript or panel (message, card, queue item) | `motion-rise` (6px up + fade) | base |
| A layer: dialog, Quick Look | `motion-pop` / `motion-palette` + scrim fade | base, slow for the palette/card |
| A menu or suggestion hanging from an anchor | `motion-drop` (4px down + fade) | fast |
| A notice or error line | `motion-fade` | fast |
| An icon replacing another (favicon over the owner dot) | `motion-fade`, keyed remount | fast |
| A toast leaving | `motion-toast-out` then remove on `animationend` | fast |
| A status dot working | opacity pulse | pulse |
| A value or a label changing in place | **none** — instant | — |
| A whole-surface switch (language, theme, page, tab view) | **none** — instant | — |

Entrances use no `animation-fill-mode`. With `forwards`/`both`, the final `transform: none` keeps
overriding the `:active` scale on every row and button the animation touched; without it, the
animation stops existing when it ends.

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
- `src/shared/motion.ts` — `MOTION_MS`, `motionDuration(step, reduced)`, and `MOTION_CSS` for the
  internal pages that do not load the renderer stylesheet (history, bookmarks, downloads, …).
- `src/main/quick-look-view.ts` — the native card's bounds animation and the page scrim fade.
- `src/renderer/src/toast.tsx` — the one exit animation that needs a component to keep drawing.
- `src/renderer/src/chrome.tsx` — `motion-live`: rows animate only after the sidebar's first paint,
  so opening the window does not animate fifty rows at once.

## Verification

```sh
node scripts/check-tokens.mjs        # rules + the whole stylesheet
npm test                             # tests/motion.test.ts among them
node scripts/motion-probe.mjs        # numbers, headless, 50 tabs + 500 rows
```

Measured 2026-12-05, headless Chrome 143 (software compositing; a lower bound), 1280×900,
50 tab rows, 500-row list, real `styles.css`:

| Scenario | Frames | p50 | p95 | max | >20ms | >50ms | Long tasks |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 50 tabs entering | 48 | 16.7ms | 16.8ms | 16.8ms | 0 | 0 | 0 |
| hover sweep across tabs | 88 | 16.7ms | 16.8ms | 16.8ms | 0 | 0 | 0 |
| 500-row scroll | 118 | 16.7ms | 16.8ms | 16.8ms | 0 | 0 | 0 |
| dialog open/close ×5 | 88 | 16.7ms | 16.8ms | 16.8ms | 0 | 0 | 0 |
| 40 messages entering | 48 | 16.7ms | 16.7ms | 16.8ms | 0 | 0 | 0 |
| reduced-motion entrance | 48 | 16.7ms | 16.7ms | 16.8ms | 0 | 0 | 0 |

Computed durations in the same run: a tab's `transform`/`opacity` `0.18s` and its colours `0.15s`;
toast exit `0.12s`; running dot `1.6s`. The entrance is live, not merely declared: a row measured
`opacity: 0` on the first frame after insertion and `opacity: 1` after 260ms. Under emulated reduced
motion every duration reports `0.001s`.

What these numbers do and do not say: the rAF interval is pinned at 16.7ms by the headless
compositor, so the useful information is the absence of long tasks and of frames over 20ms while
the animations run, not GPU headroom. A real Electron window on the target machine is the final
check; it was deliberately not started in this lane.
