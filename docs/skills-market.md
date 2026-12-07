# Skills market and suggestions

This batch adds four connected surfaces: a configurable skills market, an offer system built from
the person's own requests, a skill writer that works from a whole conversation, and a per-site switch
for the selection bar.

## Market index format

The market URL is one settings value (`skillsMarketUrl`). Empty is the default and means **no
market**: Aster does not ship anyone else's catalogue, and an install that never sets a URL never
fetches one. The URL must be `http(s)`; anything else is stored as empty.

The index is JSON, at most 2 MiB, at most 500 entries:

```json
{
  "version": 1,
  "generated": "2026-12-01T00:00:00Z",
  "skills": [
    {
      "id": "daily-news-digest",
      "name": "Daily news digest",
      "description": "Collect the front page and summarise it.",
      "version": "1.2.0",
      "sites": ["news.example.com"],
      "icon": "data:image/png;base64,…",
      "source": "https://example.com/skills/daily-news-digest",
      "instructions": "# Daily news digest\n…"
    }
  ]
}
```

A bare array of entries is accepted as well, for a hand-written index used to test the setting.

| Field | Required | Meaning |
|---|---|---|
| `id` | no | Folder-safe id (`[a-z0-9][a-z0-9._-]{0,63}`). Derived from the name when absent or invalid. Duplicate ids keep the first and report the rest. |
| `name` | yes | Shown name; also the skill file's `name` frontmatter. |
| `description` | no | One line for the row and the agent's catalogue. |
| `version` | no | Defaults to `0`. Compared segment by segment; `1.2` equals `1.2.0`. |
| `sites` | no | Hosts, normalised (`https://www.Example.com/x` → `example.com`). A skill covers its host and subdomains. |
| `icon` | no | Small data URL (`png`, `jpeg`, `webp`, `gif`, `svg+xml`), at most 64 KiB. Anything else is dropped. |
| `source` | no | The entry's page, shown as "来源" and kept in the skill's frontmatter. |
| `instructions` | yes | The complete SKILL.md body. At most 128 KiB. |

Malformed entries are dropped one at a time and counted in `problems`; one bad entry never makes the
market look offline.

### Installed-skill bookkeeping

`skill-market.json` in the user data directory keeps the last successful index, its `fetchedAt`, the
last error, and per-entry records `{ folder, version, hash, marketVersion }`. The hash is of the exact
file Aster wrote. Reconciliation:

| File on disk | Hash matches | Market version | State |
|---|---|---|---|
| absent | — | — | `add` |
| present | yes | same/older | `added` |
| present | yes | newer | `update` (applied automatically on refresh) |
| present | no | newer | `confirm` (only overwritten with an explicit force) |

A failed fetch never empties the market: `refresh` answers with the cached entries, the cached
`fetchedAt`, and `error`. The page shows all three.

## Suggestion state machine

Evidence is read from disk: `chats/*.json` (both engines write the same record) plus history,
including `history-imported.jsonl`. A request's site comes from the user message's `site` (filled by
main from the active tab), else from the first page the user quoted, else from a host named in the
request that appears in history. Learning runs 1.5 s after startup, 250 ms after a reply finishes,
immediately after a history import, and whenever the renderer asks for suggestions.

Requests are grouped by `site + normalise(text)` where text is trimmed, whitespace-collapsed and
lower-cased. Requests shorter than four characters are chatter and are ignored.

| Evidence | Offer | Where |
|---|---|---|
| same request seen ≥ 2 times | reply offer (`count` = all time) | under the newest reply to that request |
| ≥ 3 occurrences at one site in the last 30 days | address-bar offer (`recentCount`) | sparkle in the address bar, once |

- The reply anchor is the newest occurrence's next assistant message. Tool turns between user and
  reply do not break the anchor.
- The address-bar offer is spent (`offeredAt`) when it is run; the reply offer remains.
- `×` (reply) or "不用" (address bar) records a refusal in `declined`, keyed by the same id. A
  refusal is never offered again, across restarts.
- `accepted` records the skill that was made; that request is not offered again.
- Offers are not stored as sentences. `why` is composed in the interface language from `count`,
  `recentCount` and `site`.
- The sidebar footer shows `pending` (offers still offerable) when it is non-zero.

The agent's empty state is ordered by the same model: skills covering the current host, then
requests often made there in the person's own words, then the two starters (summarize / translate).
A skill whose file declares `inputs` opens those fields in the composer; required fields block send,
and the values are appended to the prompt as `name: value` lines.

## Save as skill

The reply card's "存为技能" calls the agent with the chat id. The writer reads the stored chat record
(so an answer produced by either engine works), shows the model the whole conversation plus the
existing skill list, and expects one of:

```json
{"question":{"text":"…","suggested":"…"}}
{"skill":{"name":"…","description":"…","sites":["host"],"instructions":"# …","replaces":"","explanation":"…"}}
```

- A question is asked one at a time, with the assistant's suggested answer as a one-click chip.
  Answering resumes the writer with that answer.
- `replaces` names an existing skill to update; a name match also updates instead of creating a
  duplicate.
- The saved card in the transcript carries the full content and the previous content, so Edit writes
  the file and Undo restores it (or removes a created one). Undo refuses if the file changed after
  the save.

## Selection bar eye

The page-side bar now receives its buttons from main again: **copy** and **👁**. The eye records the
current host in `hiddenSelectionSites`; from then on main clears the bar for that host before any
geometry is computed. Settings lists the hosts and restores one at a time. The page script accepts a
`place` message carrying `actions`, and the Android-style message relay forwards `clear` as well.

## Differences from the reference browser

- **Source.** The reference browser reads its own site/repository and falls back to jsDelivr. Aster fetches one
  configurable index and has no built-in catalogue.
- **Icons.** The reference browser fetches icons per file through jsDelivr. Aster carries an optional small data URL
  in the index and stores it in the skill's frontmatter; there is no second network request.
- **Versions.** The reference browser stores a source record beside the skills and a separate seed record. Aster keeps
  one `skill-market.json` with per-entry hashes; frontmatter `source` lets a restored skill folder
  still be recognised.
- **Suggestions.** The reference browser's agent writes suggestions ahead of time (AI-authored drafts, schedule
  awareness, "both" chat+browsing evidence). Aster derives offers synchronously from stored prompts
  and history; the model is involved only when a skill is actually written, which avoids paying for
  suggestions nobody sees.
- **Market offers in the address bar.** The reference browser can offer market skills for the current site. Aster's
  address-bar offer is evidence-based only; market entries live in the Skills page.
- **Skill writer.** The reference browser's "save as skill" flow is embedded in its agent tool loop. Aster runs a
  dedicated non-streaming writer turn and records the result as a transcript card.

## Limits verified

- Market fetch/add/update/confirm/offline, reply offer, address-bar offer + refusal, welcome order,
  composer inputs, sidebar count and the eye's hide/restore path were exercised against a dev build
  over CDP with a local index server.
- The model-dependent writer turn (question or skill) was not exercised end-to-end in that run: it
  needs a live provider. Its parsing, prompt construction and file round trip are covered by tests
  for the pieces that do not need a model; the card's Edit/Undo persistence is exercised through the
  agent RPC types but not through a model response.
