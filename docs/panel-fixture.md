# The agent panel's dev-only scene setter

The agent panel is the largest renderer surface in this repo, and the one thing every split of it has to
prove is "the picture did not change". A fresh profile shows it empty, and the states that matter (messages,
tool rows, a draft under a card) need a real agent turn - an engine, a backend, and a conversation. Until now
that meant nobody could pose those states on purpose, so a move was verified by `tsc` and by reading code.

This is the fixture that poses them. It is **not shipped**: the entry does not exist in a normal build.

## 1. What it is

A compile-time constant, `__ASTER_PANEL_FIXTURE__`, defined in `electron.vite.config.ts` for both the renderer
and the main bundle as `process.env.ASTER_PANEL_FIXTURE === '1'`. In `src/renderer/src/main.tsx`:

```ts
if (__ASTER_PANEL_FIXTURE__) void import('./dev/panel-fixture')
```

A normal build substitutes a literal `false`, so the branch is dead and the bundler never emits the chunk.
The module sets `window.__asterPanelFixture(name)`; a script calls it, the store is filled, the panel renders.

## 2. How to run it

```bash
ASTER_PANEL_FIXTURE=1 npm run build
ASTER_USER_DATA=<temp dir> node_modules/electron/dist/electron.exe . --remote-debugging-port=9499
```

Then either script below, with `--port 9499`.

## 3. The four states

```
empty     no messages, panel and composer present - the welcome surface
messages  six messages (user 2 / assistant 3 / tool 1) + one question card + one queue item + an EngineFailure
tools     three tool rows (running / done / error) between two short replies
typing    `messages`, then a real Input.insertText into the composer - the draft lives in the composer's own
          useState, so it can only arrive through an input event, and this is the state where a draft and a
          card are on screen at once
```

## 4. The two scripts, and the control each one owes

`scripts/panel-dom.mjs` - a structural reading. JSON with counts (messages / users / assistants / tool rows /
tool errors / cards / queue items / empty state), boxes for the panel, scroller, composer, textarea and last
message, computed `display`/`visibility`/`opacity`, and the scroll height. Keys are written in a **fixed order**
(not sorted: sorting would turn every future field addition into a whole-file diff), boxes are rounded, and
nothing in it is a timestamp or a per-run id.

```
(no --repeat: a negative control is two independent calls and a cmp - see below)
--control remove-message         positive control: messages 6 -> 5 (users 2 -> 1)
--control panel-width            positive control: panel width 380 -> 392
                                (run again without --control: back to 6 / 380)
```

### The negative control: two calls, two files, two `cmp`s

`--repeat` used to promise this and could not deliver it: it wrote the same in-memory summary twice,
so the second file could never disagree with the first. A control that cannot fail is worse than no
control, because it gets cited. It is gone. Run the script twice instead:

```powershell
node scripts/panel-dom.mjs --state messages --out /c/tmp/neg-a.json
node scripts/panel-dom.mjs --state messages --out /c/tmp/neg-b.json
cmp /c/tmp/neg-a.json /c/tmp/neg-b.json          # must be identical, and says nothing if it is
```

Then the half that gives the first one meaning - the control must be able to fail:

```powershell
node scripts/panel-dom.mjs --state typing   --out /c/tmp/pos-c.json
cmp /c/tmp/neg-a.json /c/tmp/pos-c.json          # must differ
```

Both `cmp` lines are the control. Only the second one can turn red when the reader stops reading the
page, which is the failure this script exists to catch.

`scripts/panel-shot.mjs` - the pixel channel, through `Page.captureScreenshot`. It captures **the UI window**,
and that is the path that came back blank here; the tab document is a different target and can be captured
(see the positive control in `#143`: a 200x200 block read back 40,000 pixels with its bbox from 0,0). Two traps,
both measured: capture the same document you changed, and give a hidden view one warm-up frame before the
first `captureScreenshot`, which otherwise times out. The tool keeps its own positive control (`--control`: a
2px change must be visible, or it reports that it cannot see and fails).

**Before you compare two shas**, print which document each one came from - otherwise a "no change" answer
can be two pictures of two different things:

```powershell
# every document the browser has open, with the one field that names it
Invoke-RestMethod http://127.0.0.1:<debug port>/json | Select-Object id, type, url
```

(`scripts/panel-shot.mjs` already reads that same endpoint at line 86 to pick its target, so this is the data
it connects with, not a second source.)

The requirement ("the picture must be of the page you changed") becomes a check the moment both shas carry a
target id next to them.

## 5. Proving it is not in a normal build

```bash
node scripts/check-fixture-absent.mjs
```

Builds three times and greps the whole of `out/` for the marker `PANEL-FIXTURE-4F1A`:

```
normal build                       0 files
ASTER_PANEL_FIXTURE=1              out/main/index.js and out/renderer/assets/panel-fixture-*.js
rebuilt without the flag           0 files
```

`tests/panel-fixture-guard.test.ts` pins the three ways that could rot without a rebuild: the define turning
into a constant, a second static import of the fixture, and the check script searching for a string the
fixture no longer contains.

## 6. What this cannot show

```
colour            a --dom reading has no colour in it
anti-aliasing     no glyph or edge rendering
2px spacing       boxes are rounded to whole pixels, and a 2px change inside a box is invisible here
stacking          an element behind another still reports the same box
a screenshot through the UI-window path proves nothing about the page; the pixel layer itself works, so
                  "no visual change" means "not measured through a path that can see the page"
```

The boundary is the point: this instrument answers "is the same structure in the same place", which is what a
move has to preserve. It does not answer "does it look the same", and no reading here should be quoted as if
it did.
