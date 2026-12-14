# `src/main/extensions/shims.ts`: the six cuts, with a reading after each

This file was 3,721 lines and was cut six times in one night. Each cut lifted a group of Chrome APIs out
into its own module and left the shim as a router. The numbers below are raw line counts of
`src/main/extensions/shims.ts` at that commit, with the two commands named in the table header.
`wc -l` and `Measure-Object -Line` do **not** count the same way (239 vs 222 at `ee3e013`), so only `wc -l` is called "raw" here.

| cut | commit | what left the file | raw (`wc -l`) | non-blank | blank |
|---|---|---|---|---|---|
| 1 of 6 | `e004cfc` | bookmarks, history | 842 | 790 | 52 |
| 2 of 6 | `e3d22db` | tabs, tabGroups, proxy | 616 | 581 | 35 |
| 3 of 6 | `71e92c1` | identity, offscreen, runtime, sessions | 533 | 503 | 30 |
| 4 of 6 | `db3c45c` | downloads | 363 | 341 | 22 |
| 5 of 6 | `45205b0` | debugger | 284 | 265 | 19 |
| 6 of 6 | `ee3e013` | management | 239 | 222 | 17 |

`raw` is `wc -l` - the convention the rest of this repository uses (`agent/index.ts` 2,404,
`src/main/index.ts` 2,455). `non-blank` is `grep -c "[^[:space:]]"`. `blank` is the difference, so the
two columns can be checked against each other without trusting either one.

On `87f1a49` (main when this was written) the file is **239 raw / 222 non-blank / 17 blank** - the same
bytes as `ee3e013`. An earlier draft of this page said the chain had "added lines back": that was a raw
count at one commit compared against a non-blank count at another. It is written down here instead of
being quietly fixed, because the page exists to stop exactly that.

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
# raw: one line per newline (POSIX convention used by this repository)
git show <sha>:src/main/extensions/shims.ts | wc -l

# non-blank: lines with at least one non-space character
git show <sha>:src/main/extensions/shims.ts | grep -c '[^[:space:]]'

# the gate's own logic-line count for HEAD (a third number, not either column above)
node scripts/arch-gates.mjs
```

If a future cut lands, add its row rather than rewriting the table: the value of this page is the
sequence, and a rewritten row loses the step that made it true.
