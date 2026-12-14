# Extension assembly runtime baseline

`tests/fixtures/extensions-runtime-baseline.json` freezes what a real extension receives from
`chrome.*` after the call has crossed the extension preload, `ipcMain`, `ExtensionShims.invoke` and
the app's own stores. It is the layer the six shims cuts could not cover: the 24-case
`tests/shims-baseline.test.ts` freezes the pure functions underneath, while this reading starts at
the extension's own API.

Current reading: **8 families, 41 cases, sha256 `70372be1ff387083e9bbdce2ec5375d1a10a3af5b6defe1a8d5a6ca0d4ce29fe`**.

## Run it

The script runs a real Electron window, so build first:

```text
npm run build
node scripts/extensions-runtime-baseline.mjs
```

Use `--write` once to replace the snapshot after a reviewed change:

```text
node scripts/extensions-runtime-baseline.mjs --write
```

`--control mutate` changes one returned value in every family and requires every family's comparison
to go red. A snapshot whose comparison cannot fail is only a printout.

```text
node scripts/extensions-runtime-baseline.mjs --control mutate
control failed as required: bookmarks: bookmarks.getTree...
control failed as required: history: history.search.text...
...
```

The test that can run in the normal suite is `tests/extensions-runtime-baseline.test.ts`. It does not
start Electron. It keeps the committed snapshot and the fixture runner's case list in sync, rejects a
per-launch extension id or tab id left in the snapshot, and checks that the fixture declares every
permission its cases call. The Electron run itself is the instrument.

## What the run does

1. Creates a fresh `ASTER_USER_DATA` directory and writes three fixed bookmarks and three fixed
   history rows. No user profile is read.
2. Starts the built app with `ASTER_TEST_HOOKS=1` and a DevTools port.
3. Loads `tests/fixtures/extensions/runtime-baseline` through the product's own
   `debugLoadFolder` hook, which still goes through the install prompt and the normal load path.
4. Opens the fixture's options page and evaluates `runner.js` there. That page is an extension
   context, so the shim installed for extension frames answers the calls.
5. Serves one 33-byte file from `127.0.0.1:9601` so `downloads.download` has a real completing download,
   then erases the row and deletes the exact file it created. The download goes through the product's
   own Downloads folder, so the script removes only the path the download returned and leaves anything
   that was already there alone. Port `9601` must be free; `--download-port` changes it.
   The filename and path are normalised in the snapshot.
6. Takes the same reading twice in the same window. The two objects must be deep-equal before either
   is compared with the committed file.
7. Stops the app, closes the local server and removes the temporary profile and downloaded file.

## Normalisation

These fields are per-launch values, not behaviour:

| Field | Written as |
| --- | --- |
| Extension id in URLs and management rows | `__self__` |
| Tab ids | `tab:1`, `tab:2`, in URL order |
| Window ids | `window:1` |
| Debugger target ids | `target:1`, `target:2`, in URL order |
| Tab-group ids | `group:1` |
| Download id | `download:1` |
| Downloaded filename/path | `__downloaded_file__` |
| Download start time | `__start_time__` |
| Offscreen document origin/url | extension id replaced with `__self__` |

The two-run equality is what decides whether a field belongs in that table. If a field differs and it
is not on this list, the right answer is to exclude it or change it to a structural comparison, not
to widen the snapshot.

## What this does not prove

- **Debugger attach/send/detach.** The CDP connection that runs the measurement is itself a debugger
  on the target side, so a second attach answers "already attached". The snapshot freezes
  `debugger.getTargets` and the invalid-tab error path only. A separate run without a CDP client
  would be needed for the success path.
- **Interactive identity flows.** `identity.launchWebAuthFlow` is not called; the snapshot freezes
  `getProfileUserInfo`, the honest `getAuthToken` refusal and `getRedirectURL`.
- **Live download controls.** The snapshot completes one download and refuses an invalid id. It does
  not pause/resume/cancel a live transfer.
- **Mutating bookmark/history operations.** Reads and refusal paths are frozen; create/update/remove
  are not. Their pure helpers are already covered by the 24-case snapshot.
- **Events.** No listener is installed, so this is a request/answer baseline, not an event baseline.
- **Rendering.** This says nothing about the extensions settings page or a toolbar button.

Those gaps are stated here rather than implied by a green run. A family with a read, a success and a
refusal is stronger than zero cases; it is not the same as every method in the family.
