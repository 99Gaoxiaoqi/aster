# `agent-panel.tsx` segment table

Measured on `e155a0a` (after `#95` moved four blocks out and `#127` fixed the counter).
`src/renderer/src/agent-panel.tsx`: **1,234 raw / 1,098 logic** by `split(/\r?\n/)` with comment lines
dropped; `scripts/arch-gates.mjs` prints **1,096** for the same file (its counter differs by 2), and the
gate's number is the one pinned in `arch-gates.mjs`. Both are given because two numbers with one name is
how a reader ends up arguing with a gate.

The companion module `agent-panel-parts.tsx` (76 raw) holds the markdown cell renderers, `readImage` and
`StopButton`. They are out of this file and out of this table.

This table is the basis for `#129` (move the message stream). **It moves no code.**

## Inbound edges

```
outside the file   1: src/renderer/src/App.tsx:2  import { AgentPanel } from './agent-panel'
inside the file    useShell 16 · useState 10 · useEffect 13 · useRef 9 · window.aster 14 (whole component)
```

## Segments

| # | segment | lines (raw) | outbound | inbound (in file / outside) | props | visible in | how to move | what proves it did not change |
|---|---|---|---|---|---|---|---|---|
| 1 | imports, types | 1-47 | react, react-markdown, shell stores | - / - | none | n/a | travels with whoever needs it | `tsc -p tsconfig.web.json` |
| 2 | `SparkIcon`, image constants | 48-54 | none | 1 site (composer) / 0 | none | composer | **move whole** (leaf) | `tsc`; no test reads it today |
| 3 | state, refs, effects | 55-704 | 16 `useShell`, 10 `useState`, 9 `useRef`, 13 `useEffect`, 14 `window.aster` | 1 site inside / **1 outside** | `leaving`, `onAnimationEnd` | always | **needs a port first**: owns draft persistence, scroll restore, arrivals, card ownership | screenshot grid + `tests/skill-run-stopped-copy.test.ts` |
| 4 | JSX header + welcome | 705-822 | segments 1-3 | internal / 0 | reads `agent.*`, `settings` | empty state, messages, tools | **add a props surface, then move** | `--dom` diff, states `empty` and `tools` |
| 5 | **message stream** | 823-913 | segments 1-4 | internal / 0 | reads `agent.messages`, `t`, `arrival`, `scrollRef` | messages, tools, typing | **`#129`: move the render, keep the mapping in the panel** | `--dom` diff, states `messages` and `typing`; plus byte-identical check of the moved JSX |
| 6 | permission card, queue, failure note | 914-941 | `PermissionCardView`, `EngineFailureNote`, `agent.queue` | internal / 0 | four panel fields | queued item, failure, action error | **not a move**: inline JSX reads four fields; needs a props surface first (see `#95` U2) | screenshot of a queued item |
| 7 | composer | 942-1229 | segments 2, 3 | internal / 0 | reads `draft`, engine menu state, `skills`, `run` | every composer state | **needs a port first** (`useComposer`) | composer screenshots + `tests/composer-engine-gate.test.ts` |
| 8 | closing markup | 1230-1234 | - | - | - | - | stays with the shell | n/a |

## What changed since the first table (numbers, not prose)

| number | first table (`391203e`) | this table (`e155a0a`) | why |
|---|---|---|---|
| raw lines | 1,295 | 1,234 | `#95` moved 61 raw lines into `agent-panel-parts.tsx` |
| logic lines | 1,141 | 1,098 (gate: 1,096) | same move; the two counters differ by construction |
| outside inbound | 1 | 1 | unchanged - `App.tsx` is still the only importer |
| markdown cells | row 2 (inside) | not in this file | moved in `#95` |
| `readImage` / `StopButton` | rows 3-4 (inside) | not in this file | moved in `#95` |
| queue / failure | row 8, "move whole once 7 has props" | row 6, **not a move** | `#95` tried it as a component and it changed shape, so it was reverted; the claim was wrong |
| message stream | row 7 (766-977) | row 5, **823-913** | the earlier range also held the header and welcome, which are a different job |

Nothing here was re-measured with the old counter: the row numbers come from `Select-String` anchors on
`e155a0a`, and the two line counts come from the two programs that print them.
