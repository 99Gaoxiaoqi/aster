# `src/main/extensions/shims.ts`: the six cuts, with a reading after each

This file was 3,721 lines and was cut six times in one night. Each cut lifted a group of Chrome APIs out
into its own module and left the shim as a router. The numbers below are raw line counts of
`src/main/extensions/shims.ts` **at that commit**, measured with
`git show <sha>:src/main/extensions/shims.ts | wc -l`-equivalent (`Measure-Object -Line` on the same
content, which counts lines the same way).

| cut | commit | what left the file | raw lines | non-blank lines |
|---|---|---|---|---|
| - | before the chain | (starting point) | - | - |
| 1 of 6 | `e004cfc` | bookmarks, history | 843 | 790 |
| 2 of 6 | `e3d22db` | tabs, tabGroups, proxy | 617 | 581 |
| 3 of 6 | `71e92c1` | identity, offscreen, runtime, sessions | 534 | 503 |
| 4 of 6 | `db3c45c` | downloads | 364 | 341 |
| 5 of 6 | `45205b0` | debugger | 285 | 265 |
| 6 of 6 | `ee3e013` | management | 240 | 222 |

Both columns are measured at that commit with `git show <sha>:src/main/extensions/shims.ts`; "raw" is
every line including blanks, "non-blank" drops empty lines. They are two counters with one name, so the
table carries both instead of choosing one and calling it raw.

On `87f1a49` (main when this was written) the file is **240 raw / 222 non-blank** - the same bytes as
`ee3e013`. Nothing was added back after the chain; an earlier draft of this page said so because it
compared a raw count at one commit against a non-blank count at another. That is the exact mistake this
page exists to prevent, so it is written down here rather than quietly fixed.
## What the numbers do and do not say

- They are **raw** line counts, not the gate's logic-line count. The gate counts logic lines (non-blank,
  non-comment) and its number for this file when it came off the ceiling list was **900** with 1,037 raw;
  that measurement was taken earlier in the same night, i.e. before the last cuts changed the file again.
  A raw count and a logic count are two different numbers with one name, so both are written here.
- They do not say the code got simpler. Six cuts moved code into six files; the shim kept the routing.
  What got smaller is the file a person has to open to answer "where is this API implemented".
- The chain is one night's work, so the shas are close together; they are listed anyway, because
  "shims.ts got smaller" without a reading per step is the kind of claim that cannot be checked later.

## How to re-measure

```text
git show <sha>:src/main/extensions/shims.ts | wc -l          # raw, POSIX
(git show <sha>:src/main/extensions/shims.ts).Count          # raw, PowerShell Measure-Object -Line
node scripts/arch-gates.mjs                                  # the gate's own logic-line count for HEAD
```

If a future cut lands, add its row rather than rewriting the table: the value of this page is the
sequence, and a rewritten row loses the step that made it true.
