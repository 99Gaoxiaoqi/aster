# Main event loop

The main process owns every IPC handler. A synchronous child process or a long synchronous loop there
does not only make one request slow; it makes every request behind it wait, including a page reveal.

## Rule

`src/main` may not add `execFileSync`, `execSync`, or `spawnSync`. `tests/no-sync-subprocess.test.ts`
fails on any new occurrence. The one existing occurrence is
`src/main/import/process-running.ts`, which runs inside `import-worker`, not in main, and says so in
its file comment.

## The 500ms default-browser read

`aster:defaultBrowser:status` used to run `reg query` with `execFileSync`. On this machine that call
held the main loop for ~0.5s on every settings open. The handler now uses
`app.isDefaultProtocolClient('https')`; the same probe measured that call at 0ms, so it needs no
subprocess or cache. The old registry parser was deleted rather than left as a second, unused answer
path.

It also fixes an answer that was always `unknown` on this machine: protocol associations live under
`HKCU\Software\Microsoft\Windows\Shell\Associations\UrlAssociations\https\UserChoice`, not
`...\CurrentVersion\Explorer\UrlAssociations` (the latter is the file-extension root). The probe
read `ProgId = KazeHTML` and `isDefaultProtocolClient('https') = false`; the old key lookup returned
`raw = null`. Do not copy the old root into a future parser.

**Positive case unverified here:** this machine's default is Kaze/Edge. We did not change the user's
system default to manufacture a `true`. When Aster is actually default, `isDefaultProtocolClient`
should answer yes; verify it after choosing Aster in Windows Default Apps, and record the result then.

## Reading

Diagnostic build: logging only, no inspector. Settings was opened by a main→renderer
`aster:action` three times in one process; the timestamp station is `action-sent` in main and the
`aster:layout:setPageHidden(true)` handler entry.

```
round 1   action -> hide received   25ms
round 2   action -> hide received    6ms
round 3   action -> hide received    6ms

aster:defaultBrowser:status          0ms / 0ms / 0ms
slow handlers (>50ms, all async)     import:sources 1233 / 710 / 1065ms
```

`import:sources` is slow but does not block: the hide is handled before it finishes, and no
synchronous >50ms handler appears in the startup-to-settings window. Slow and blocking are different
readings; only the latter belongs to this rule.

## Gate evidence

```
tests/no-sync-subprocess.test.ts    base pass
                                    add src/main/rogue.ts with execSync => 1 fail
suite                               2105 pass / 0 fail / 1 skip @ concurrency 3 · free 4.0 GB
tsc node + web                      0 / 0
check-tokens                        0 violation / 3315 declarations
```
