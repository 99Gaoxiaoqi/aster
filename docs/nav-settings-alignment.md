# Navigation, settings and skills: three owner-reported gaps

Owner report (2026-12-03): a Google result clicked from the address bar did not navigate; the
settings page did not work the way the reference browser's does; skill capture was not aligned.
This note records what was reproduced, what changed, where the result still differs, and what the
change does not cover.

## 1. A link click that did nothing

### Reproduction (built app, real window, CDP)

The harness needs two things a fresh profile does not have: the first-run wizard closed (its modal
hides every page view, so a page reports `innerWidth 0` and a dispatched click lands nowhere) and a
page target that has been brought to front with focus emulation on. With those, a Google search page
was opened and three gestures were dispatched at the result's box:

| Gesture | Before (`windowOpenHandler` denied and made a background tab) | After |
| --- | --- | --- |
| Plain click on a result (`/goto` link, no target) | same-tab navigation (unaffected by the handler) | same-tab navigation; the page reached `bilibili.com` (the harness network then timed out) |
| Ctrl+click on a result | a new tab exists, **not in front**; the person sees no change | a new tab exists behind the page being read, as Chrome does |
| Click on a `target="_blank"` result | a new tab exists, **not in front**; the click reads as dead | the page's own contents adopted as a tab **in front** (792x828 in the harness) |
| Script that calls `window.open(url)` | a new tab, not in front, and `window.opener` lost | a tab in front whose `window.opener` is **present** (adoption) |

The first row was never the handler's fault, which is why "clicking any result does nothing" was
wrong as a description: what did nothing was the new page the handler hid behind the current one.

### The change

- `src/main/window-open.ts` (pure, tested): the disposition decides `active` (`background-tab` only
  stays behind; every other value comes to the front), and a `new-window` whose feature list names a
  popup is flagged. Chrome's reading of a feature list decides what a popup is.
- `browser-manager.ts`: the handler returns `allow` with `createWindow`, adopting the page's own
  `webContents` into a new `WebContentsView`; `createTab` gained a main-only `webContents` input.
  A sized popup with no real click/keypress in the last 1.5 s is refused (a timer is not a person).
- A destroyed or missing contents falls back to a normally loaded tab, so the click still lands.

## 2. Settings

The surface was one modal scroll of eighteen sections. It is now a pane list (eight sections) with a
search, the chosen pane alone, rows whose label and explanation sit left and control right, hairline
separators inside a card, and switches for booleans (browsing rules + the agent panel). Narrow
widths turn the list into one select. Measured in the built app: dialog 980x791, nav 220 px, panes
758 px, zero horizontal overflow; search "快捷键" leaves one section and opens it; narrow layout
swaps the list for the select.

Differences from the reference settings page, deliberately or not yet closed:

- It is still a dialog over the shell, not a page in the window's content area.
- Search filters the **section list** only. The reference also hides non-matching rows inside the
  chosen pane and moves the first match into view; the words per pane are in
  `settings.words.<pane>` in both catalogs.
- No deep link into a pane (the reference's `pages:takeIntent`), and no per-row icon tiles.
- The reference's speech, proxy, activity and translation panes have no Aster equivalent; none was
  invented for this change. Their words are not offered by the search either.
- Remaining selects that are choices (theme, accent, language, size, idle delay) stay selects, as in
  the reference; only two-state toggles became switches.

## 3. Skills

Differences from the reference's skill flow and what was aligned:

- Entry: File › Record a skill…, whose label becomes Stop recording while a recorder is open, and the
  command palette's "录制技能…". Both reach one channel (`aster:skills:record`); the renderer opens the
  agent panel, where the recorder's stop/review/save controls live. The reference shows a toast with
  Stop/Cancel instead.
- Format: a skill is `<name>/SKILL.md`, the Agent Skills layout. Aster's own frontmatter
  (`name`, `description`, `version`, `source`, `sites`, `icon`, `inputs`) is unchanged, so the file
  remains one standard field set without a YAML dependency. Existing loose `<name>.md` files are
  migrated on startup; a folder that already owns the name wins, and the stray file is left.
- Save/edit/delete/run: the store, the agent's skill tools and the undo path all use one path module
  (`src/main/skill-path.ts`), so save, edit, delete, undo and the editor's displayed path address
  the same folder. Live check: save produced `weekly-review/SKILL.md`; list/read/edit/delete worked.
- Not aligned: the reference records clicks, fills, choices and submits from the page and has a model
  write the skill up. Aster's recorder still records navigation steps only and renders the draft
  deterministically after the person names it. That capture is the larger, separate change.

## Verification

- `npm run typecheck`: green (both projects).
- `npm test`: 1654 tests, 1653 pass, 0 fail, 1 skip. New tests: `window-open` (8),
  `settings-sections` (3), `skills-store-format` (5), the menu row (1).
- CDP checks above ran against `out/` built from the committed tree, on an isolated `ASTER_USER_DATA`.

Harness notes for the next person: a fresh profile opens the first-run wizard, which is a modal and
therefore hides every page view (`setPageHidden(true)`), so a page's `innerWidth` is 0 and a
dispatched click hits nothing. Preseed `{"firstRunDone": true}` in the profile's `settings.json`, or
dismiss the wizard, before judging any navigation bug.
