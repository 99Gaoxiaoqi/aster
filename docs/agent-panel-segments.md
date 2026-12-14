# `agent-panel.tsx` segment table

Measured on `391203e` (`src/renderer/src/agent-panel.tsx`): **1,295 raw lines, 1,141 logic lines**.
The arch gate (`scripts/arch-gates.mjs`) pins this file at 1,142 logic lines, so it may only shrink.

This table is the first step of the `#95` split. **It moves no code.** Each row is a segment a
different person could change on their own; the point of the table is to say which rows can be moved
whole and which need a port designed first.

## The one thing a line count cannot tell you

Inbound edges are the cost. `agent-panel.tsx` has **one** importer outside itself:

```
src/renderer/src/App.tsx:2   import { AgentPanel } from './agent-panel'
```

Every other edge is *inside* the file: the 16 `useShell` selectors, the 10 `useState`, the 13
`useEffect`, the 9 `useRef` and the 14 `window.aster` calls all live on the same component instance,
so a segment that reads one of them cannot be lifted into its own module without being handed it.

## Segments

| # | segment | lines (raw) | outbound | inbound (in file / outside) | props | visible in | how to move | what proves it did not change |
|---|---|---|---|---|---|---|---|---|
| 1 | imports, types | 1-47 | react, react-markdown, `./markdown-table`, shell stores | — / — | none | n/a | moves with whoever takes the helpers | `tsc -p tsconfig.web.json` |
| 2 | markdown cell helpers (`SparkIcon`, `markdownCellAttributes`, `MarkdownTableCell`, `MarkdownTableHeader`) | 48-74 | `markdown-table` | 2 sites (`components={{ td, th }}`) / 0 | none; pure functions of children | every message with a table | **move whole** - leaf, no state, no `t()` | `tests/agent-table-overflow.test.ts` |
| 3 | `readImage` | 75-96 | `FileReader` | 2 sites (draft rehydrate, send) / 0 | none; `File -> Promise<string \| null>` | composer with images | **move whole** | no test today; the move is type-checked only |
| 4 | `StopButton` | 97-115 | `useExitWhenClosed` | 1 site (composer actions) / 0 | `running`, `label`, `onStop` | a run in flight | **move whole** | `tests/skill-run-stopped-copy.test.ts` (copy), screenshot of the running state |
| 5 | panel state and effects | 116-367 | 16 `useShell`, 10 `useState`, 9 `useRef`, 13 `useEffect`, 14 `window.aster` | 1 site (`App.tsx`) / **1** | `leaving`, `onAnimationEnd` | always | **needs a port first**: the effects own draft persistence, scroll restore, arrivals, card ownership | screenshot grid (`scripts/visual-shots.mjs`) + `tests/skill-run-stopped-copy.test.ts` |
| 6 | handlers (`onScroll`, cards, `submit`, engine menu) | 368-764 | every state above | internal only / 0 | closes over ~20 locals | composer and cards | **needs a port first**: `submit` alone reads draft, images, engine, skills, run | `tests/composer-engine-gate.test.ts`, card screenshots |
| 7 | panel JSX: header, welcome, message stream | 766-977 | segments 1-6 | internal only / 0 | reads `agent.*` directly | empty state, messages, tool rows, failure, cards | **add a props surface, then move** | one screenshot per state in the grid |
| 8 | queue + failure/error note | 978-1002 | `agent.queue`, `EngineFailureNote` | internal only / 0 | `agent.queue`, `agent.failure`, `agent.error` | queued items, failure | **not a move: inline JSX reads four panel fields; needs a props surface first (see U2)** | screenshot of a queued item; `EngineFailureNote` has its own test |
| 9 | composer JSX (context, attachments, tools, actions, notes) | 1003-1287 | segments 3, 4, 6 | internal only / 0 | reads `draft`, `engineMenu*`, `skills`, `run` | every composer state | **needs a port first**; this is the row the card calls `useComposer()` | `tests/composer-engine-gate.test.ts` + composer screenshots |
| 10 | closing markup | 1288-1295 | — | — | — | — | stays with the shell | n/a |

## What this table changes about the plan

- Rows 2, 3, 4 are **moveable today**: leaves with zero inbound edges from the outside, one or two
  call sites inside. Together they are 70 raw lines - not enough to matter, but they cost nothing.
- Rows 5, 6, 9 are **not** "big segments to cut". They are one object: a single component instance's
  state, the handlers that close over it, and the JSX that reads it. Cutting any one of them first
  means passing that state through, which is a **different change** from moving code.
- Row 7 cannot be moved before row 9 has a props surface, because both read `agent.*` from the same
  hook call; moving 7 first would leave the composer reading a state object it no longer owns.

## Recommendation for the first code cut

Cut **rows 2 + 3 + 4 + 8** into one new module each (or one `agent-panel-parts.tsx` for 2+4), verify by
screenshot, and only then design the composer port for row 9. That way every later cut is measured
against a panel that already lost the parts that had no edges.
