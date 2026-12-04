# Topbar overlap: Agent toggle vs space switcher

Recorded 2026-12-05 in a built app (`npm run build` + `electron .` with
`ASTER_TEST_HOOKS=1`, fresh `ASTER_USER_DATA`, CDP on `:9333`), 1440x920
viewport.

## The bug

`.topbar` renders **three** children:

1. `.topbar-main` (brand + navigation + address field),
2. `.pins` (the pinned-pages strip),
3. `.top-actions` (Agent toggle + window controls).

The stylesheet gave it two columns and no explicit rows. The third child
therefore wrapped onto an implicit row at column 1, which is the sidebar's
area. Measured in the broken build:

| Control | x | y | w | h |
|---|---:|---:|---:|---:|
| `.agent-toggle` (in `.top-actions`) | 12 | 52 | 90 | 34 |
| `.space-current` (sidebar header) | 10 | 60 | 70 | 26 |

The Agent toggle's centre (57,69) is inside the space switcher's box
(10..80, 60..86), so the switcher received the click — matching the Playwright
report `space-current intercepts pointer events`.

The second cause was structural: `.shell` reserved a fixed 46px row for the
topbar, so the pins row had nowhere to live even after the wrap was explained.

## Fix

`src/renderer/src/styles.css`

- `.shell`: first row `auto` instead of `var(--top-height)`.
- `.topbar`: `grid-template-rows: var(--top-height) auto`; row gap 0.
- `.topbar-main`: row 1 / column 1.
- `.top-actions`: row 1 / column 2 (explicit, so it cannot wrap again).
- `.pins`: row 2 / `grid-column: 1 / -1` — the strip sits under the address
  row, which is where its own comment always said it belonged.

Two adjacent defects in the space switcher surfaced while exercising it:

- `.spaces-bar` had `position: static`, while `.space-list` is
  `position:absolute; top:100%`. The list anchored to the viewport and opened
  at `y=924` in a 920px window.
- `.spaces-bar` had `overflow-x: auto`; the other axis computes to `auto`, so
  the same rule clipped the dropdown to the bar's 43px and made its rows
  unhittable (`elementFromPoint` over “新建空间” returned a tab title).

The bar is now `position: relative` and not a scroll container.

## After (same window, same profile)

| Control / region | x | y | w | h | hit-tests to itself |
|---|---:|---:|---:|---:|---|
| `.topbar` | 0 | 0 | 1440 | 78 | — |
| `.topbar-main` (row 1) | 12 | 0 | 1294 | 34 | — |
| `.agent-toggle` | 1188 | 6 | 90 | 34 | yes |
| window controls (min/max/close) | 1290 / 1336 / 1382 | 0 | 46 | 46 | yes |
| `.pins` row (row 2) | 12 | 46 | 1416 | 32 | — |
| `.pin-add` | 22 | 51 | 90 | 22 | yes |
| `.workspace` | 0 | 78 | 1440 | 842 | — |
| `.sidebar` | 0 | 84 | 248 | 830 | — |
| `.space-current` | 10 | 92 | 70 | 26 | yes |
| `.space-list` when open | 10 | 130 | 180 | 100–162 | rows hittable |
| sidebar toolbar (`新标签页/历史/设置/固定`) | 8 / 47 / 86 / 125 | 133 | 30 | 30 | yes |
| `.page-wrap` | 254 | 84 | 794 | 830 | — |
| `.agent-panel` | 1054 | 84 | 380 | 830 | — |

Behaviour checks through CDP `Input.dispatchMouseEvent` (trusted pointer, not
`element.click()`):

- Agent toggle at (1233,23): panel count 1 → 0 on first click, 0 → 1 on the
  second; the toggle keeps `agent-toggle on` only while the panel is present.
- Space switcher at (45,105): menu opens at 10,130 under the bar.
- “新建空间” at (100,212): a second space appears in the list.
- Second space row at (70,217): active name changes to 空间 2 and the menu
  closes; opening again and clicking 空间 1 changes it back.

## Other lane controls

Inventory at the same window (all visible `button/input/select/textarea/a/
[role=button]` inside `.topbar`, `.pins`, `.sidebar`, `.workspace`): every
entry returned `hitSelf: true` after the fix. The only conditional additions
not present on a fresh profile are the address-bar skill sparkle and the
sidebar skill-suggestion foot row; both live inside an already-positioned
container (`.address-wrap`, `.sidebar-foot`) and are not topbar grid children.

- profiles lane: `.space-current` + inline profile menu (now anchored and
  unclipped); no topbar child.
- market lane: address-bar sparkle inside `.address-wrap`; market UI is inside
  the settings dialog, which is a modal.
- wiring lane: `.sidebar-toolbar` buttons and `<browser-action>` extension
  buttons are inside the sidebar, not the topbar.
- pins lane: the `.pins` strip was the third topbar child that caused the
  wrap; it now has its own row.

## Gates

`npm run typecheck` green; `npm test`: 1504 tests, 1503 pass, 0 fail, 1 skip.
Regression tests added in `tests/panel-layout.test.ts` pin the topbar's
row/column contract and the space menu's anchor/clipping rules.
