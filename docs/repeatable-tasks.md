# Repeatable tasks (minimal loop)

Settings › Scheduled tasks now has a **Repeatable tasks** card: save a named prompt template with an
optional schedule, run it by hand ("Run now"), switch it off/on, or delete it.

## What it does

- **Store**: `repeatable-tasks.json` in the user-data directory (`src/main/repeatable-tasks.ts`).
  Rows hold `name`, `prompt`, `schedule` (`daily` / `weekly` / `once`, or `null` for manual only),
  `enabled`, `lastRunAt`, `createdAt`, `updatedAt`; `nextAt` is computed on read.
- **Runner**: once a minute (first tick 20 s after startup, like the skill schedule runner), asks
  `src/main/scheduler.ts`'s `dueAt` which enabled tasks are due. `lastRunAt` is written before the
  prompt runs, so a failed run is not retried every tick; several missed occurrences collapse into a
  skipped count instead of a burst of runs.
- **Manual run**: "Run now" calls `agent.prompt({ text })` with the saved prompt; it does not change
  the schedule or `lastRunAt`.
- **UI**: `src/renderer/src/repeatable-tasks-view.tsx` reuses the Scheduled tasks sentence parser
  (`schedule-text.ts`) and `schedule.*` catalog keys for schedule labels; its own copy lives in
  `src/renderer/src/copy/repeatable-tasks.ts` (the main catalog is frozen).

## Boundaries of this card

- Runs use the current foreground agent conversation, like scheduled skills; there is no per-task
  conversation or run-history table yet.
- Editing an existing task through IPC is supported by the store (`save` with an `id`), but the card
  only creates, toggles, runs, and deletes.
- No flow steps, typed parameters, tables, revisions, confirmation points, repair, batch runs,
  schedules UI beyond the existing sentence parser, or password vault. Those remain follow-up cards.
- `bookmarks.create` still has no folder model (Aster bookmarks are one flat list under "Other
  bookmarks"); creating a folder or a duplicate node in another folder is still refused/limited.
- `chrome.storage.sync` repair copies local data only when sync is missing or empty; sync data that
  already exists is never overwritten and missing-key merging is not attempted.
