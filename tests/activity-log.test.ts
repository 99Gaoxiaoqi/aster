/**
 * @kind regression
 *
 * The activity log's two promises, each pinned in both directions: a URL is stored without the parts
 * that make it a credential, and an entry that cannot describe an event is not stored at all.
 *
 * The negative cases are the ones that matter here. `scrubUrl` looks like a `new URL()` wrapper until
 * someone checks that `?token=…` is gone; a log that keeps the query is worse than no log, because it
 * is the file people paste into bug reports. The same holds for rejecting entries: an unknown kind or
 * an empty label produces a row nobody can act on, and a list of those is not a record of anything.
 *
 * Not covered, and not claimed: whether the panel reads these in a useful order, and whether the events
 * are emitted at the right moments. Those need wiring that does not exist yet.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import { ActivityLog, MAX_ENTRIES, normalizeEntry, scrubUrl } from '../src/main/activity-log';

const created: string[] = [];
// Every scratch directory is removed when the file finishes. Leaving them behind made this suite grow
// `%TEMP%` by one directory per test, which is the same defect the ACL test carried: a check whose own
// side effect is what it is supposed to detect.
const cleanUp = (): void => {
  for (const directory of created.splice(0)) rmSync(directory, { recursive: true, force: true });
};
after(cleanUp);
// The runner starts this file as its own process; `exit` catches the paths where a hook would not run.
process.on('exit', cleanUp);

const scratch = (): string => {
  const directory = mkdtempSync(path.join(tmpdir(), 'aster-activity-'));
  created.push(directory);
  return path.join(directory, 'activity.jsonl');
};

test('a stored url keeps its origin and path and drops everything that identifies the visit', () => {
  assert.equal(scrubUrl('https://example.com/a/b?token=abc#frag'), 'https://example.com/a/b');
  assert.equal(scrubUrl('https://user:pw@example.com/x'), 'https://example.com/x');
  assert.equal(scrubUrl('http://example.com'), 'http://example.com/');
});

test('an internal page or a script url is not activity a person needs to read back', () => {
  // aster:// is the browser's own UI and javascript: is code. Neither is a place the user went.
  assert.equal(scrubUrl('aster://history'), '');
  assert.equal(scrubUrl('javascript:alert(1)'), '');
  assert.equal(scrubUrl('not a url'), '');
});

test('an entry with a known kind, a label and no detail is stored', () => {
  const entry = normalizeEntry({ kind: 'tool', label: 'fetch_page' }, 1_700_000_000_000);
  assert.deepEqual(entry, { at: 1_700_000_000_000, kind: 'tool', label: 'fetch_page', ok: true });
});

test('an entry that cannot describe an event is refused instead of stored blank', () => {
  assert.equal(normalizeEntry({ kind: 'wish' as never, label: 'x' }), null);
  assert.equal(normalizeEntry({ kind: 'tool', label: '   ' }), null);
});

test('a long label or detail is cut to one scannable line', () => {
  const entry = normalizeEntry({ kind: 'navigate', label: 'a'.repeat(300), detail: 'b'.repeat(300) }, 0);
  assert.equal(entry?.label.length, 120);
  assert.equal(entry?.detail?.length, 200);
});

test('the log reads back newest first and survives a reopen', () => {
  const file = scratch()
  const clock = { now: 1_000 }
  const log = new ActivityLog(file, () => clock.now)
  log.append({ kind: 'navigate', label: 'first' })
  clock.now = 2_000
  log.append({ kind: 'download', label: 'second' })

  // A new instance stands in for the next launch: the file is the state, not the object.
  const reopened = new ActivityLog(file)
  assert.deepEqual(
    reopened.list().map((entry) => entry.label),
    ['second', 'first']
  )
});

test('a corrupted line is dropped instead of appearing as an event', () => {
  const file = scratch()
  const log = new ActivityLog(file, () => 1)
  log.append({ kind: 'permission', label: 'allowed camera' })
  writeFileSync(file, `{"kind":"tool","label":"half writ\n${readFileSync(file, 'utf8')}`, 'utf8')
  assert.deepEqual(
    log.list().map((entry) => entry.label),
    ['allowed camera']
  );
})

test('the file is trimmed to the newest entries so a long session cannot grow it without bound', () => {
  const file = scratch()
  let now = 0
  const log = new ActivityLog(file, () => now++)
  for (let index = 0; index < MAX_ENTRIES + 5; index++) log.append({ kind: 'tool', label: `t${index}` })
  const kept = readFileSync(file, 'utf8').trim().split('\n')
  assert.equal(kept.length, MAX_ENTRIES)
  assert.equal(log.list(1)[0]?.label, `t${MAX_ENTRIES + 4}`)
});
