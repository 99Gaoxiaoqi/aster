/**
 * @kind regression
 *
 * The activity store's three promises, each pinned where it can actually fail:
 *
 *   Parity. The store is only allowed to be a different *storage*, never a different *log*. So the
 *   strongest test here is a differential one: the same inputs go into the old JSONL log and the new
 *   store, and the answers must be identical - including the rejected inputs, the cap, and the order a
 *   clock that steps backwards produces.
 *
 *   Migration. Repeatable (run twice, same rows), resumable (stop at a chunk boundary, continue, and the
 *   result is indistinguishable from one uninterrupted run), and honest about a source that changed
 *   underneath it.
 *
 *   Failure is a value. A file that is not a database, a directory that cannot be created, a runtime
 *   without `node:sqlite` - each must leave the store answering `health()` with the reason, answering
 *   `list()` with nothing, and *never* looking like "there was no activity".
 *
 * Not covered: whether the page shows the banner, and whether the main process calls `startMigration`
 * at the right moment. Both need wiring that does not exist yet, and this file does not claim them.
 */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import test, { after } from 'node:test';

import { ActivityLog, MAX_ENTRIES, type ActivityInput, type ActivityKind } from '../src/main/activity-log';
import { ActivityStore } from '../src/main/activity-store';

const created: string[] = [];
const opened: ActivityStore[] = [];
// Handles first, then directories: a SQLite file that is still open cannot be removed on Windows, and the
// cleanup itself failing with EBUSY would hide which test really failed.
const tracked = (store: ActivityStore): ActivityStore => {
  opened.push(store);
  return store;
};
after(() => {
  for (const store of opened.splice(0)) store.close();
  for (const directory of created.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const scratch = (): string => {
  const directory = mkdtempSync(path.join(tmpdir(), 'aster-activity-store-'));
  created.push(directory);
  return directory;
};

/** One line in the shape `ActivityLog` writes, built here so the test controls every byte. */
const line = (at: number, label: string, kind: ActivityKind = 'navigate'): string =>
  JSON.stringify({ at, kind, label, ok: true });

const writeLegacy = (file: string, lines: string[]): void => {
  writeFileSync(file, lines.length === 0 ? '' : `${lines.join('\n')}\n`);
};

const newStore = (directory: string, database = 'activity.db', legacy = 'activity.jsonl'): ActivityStore =>
  tracked(
    new ActivityStore({
      database: path.join(directory, database),
      legacy: path.join(directory, legacy),
      clock: () => 1000,
    }),
  );

test('the store answers exactly what the JSONL log answers', () => {
  const directory = scratch();
  const log = new ActivityLog(path.join(directory, 'log.jsonl'), () => 1000);
  // A separate legacy path on purpose: this test is about two implementations agreeing, not about a
  // migration, and pointing both at one file would make a later migration double-import in a confusing way.
  const store = tracked(
    new ActivityStore({
      database: path.join(directory, 'log.db'),
      legacy: path.join(directory, 'never-imported.jsonl'),
      clock: () => 1000,
    }),
  );

  const inputs: ActivityInput[] = [
    { kind: 'navigate', label: 'https://example.com/', at: 10 },
    { kind: 'tool', label: 'open-tab', detail: 'two words', at: 20 },
    // Same label and same instant as nothing else: identical content, different event.
    { kind: 'navigate', label: 'https://example.com/', at: 10 },
    // A clock that steps backwards must not reorder history: the JSONL log stored append order.
    { kind: 'permission', label: 'denied', ok: false, at: 5 },
    { kind: 'not-a-kind' as ActivityKind, label: 'rejected', at: 30 },
    { kind: 'download', label: '   ', at: 40 },
  ];

  for (const input of inputs) assert.deepEqual(store.append(input), log.append(input));
  for (const limit of [1, 2, 3, 5, 200, 0, -3]) {
    assert.deepEqual(store.list(limit), log.list(limit), `list(${limit}) differs from the JSONL log`);
  }

  store.clear();
  log.clear();
  assert.deepEqual(store.list(), log.list());
  assert.equal(store.health().entries, 0);
});

test('the cap is the same cap, and it keeps the newest', () => {
  const directory = scratch();
  const log = new ActivityLog(path.join(directory, 'cap.jsonl'), () => 1000);
  const store = tracked(
    new ActivityStore({
      database: path.join(directory, 'cap.db'),
      legacy: path.join(directory, 'never-imported.jsonl'),
      clock: () => 1000,
    }),
  );

  for (let index = 0; index < MAX_ENTRIES + 5; index += 1) {
    const input: ActivityInput = { kind: 'navigate', label: `page-${index}`, at: index };
    store.append(input);
    log.append(input);
  }

  assert.equal(store.health().entries, MAX_ENTRIES);
  assert.deepEqual(store.list(MAX_ENTRIES), log.list(MAX_ENTRIES));
  assert.equal(store.list(MAX_ENTRIES)[0].label, `page-${MAX_ENTRIES + 4}`);
});

test('two identical lines stay two events, because they happened twice', async () => {
  const directory = scratch();
  const file = path.join(directory, 'activity.jsonl');
  const repeated = line(7, 'same instant, same page');
  writeLegacy(file, [repeated, repeated]);

  const store = newStore(directory);
  const state = await store.migrate();
  assert.equal(state.state, 'done');
  assert.equal(store.health().entries, 2, 'content-addressed identity would have collapsed these into one');
  const listed = store.list(10);
  assert.equal(listed.length, 2);
  assert.equal(listed[0].label, 'same instant, same page');
});

test('migrating twice is the same as migrating once', async () => {
  const directory = scratch();
  const file = path.join(directory, 'activity.jsonl');
  writeLegacy(file, [line(1, 'a'), line(2, 'b'), 'not json at all', line(3, 'c'), '{"at":"soon"}']);

  const store = newStore(directory);
  const first = await store.migrate();
  const snapshot = { list: store.list(10), entries: store.health().entries, migration: first };

  const second = await store.migrate();
  assert.deepEqual(store.list(10), snapshot.list);
  assert.equal(store.health().entries, snapshot.entries);
  assert.deepEqual(second, snapshot.migration, 'a second run changed the reported migration state');
  // Two unusable lines were counted, not repaired into rows that claim something happened.
  assert.equal(store.health().entries, 3);
  assert.equal(first.state === 'done' ? first.skipped : -1, 2);
});

test('an interrupted migration resumes to the same rows as an uninterrupted one', async () => {
  const lines = Array.from({ length: 10 }, (_, index) => line(index + 1, `event-${index}`));

  const whole = scratch();
  writeLegacy(path.join(whole, 'activity.jsonl'), lines);
  const reference = newStore(whole);
  await reference.migrate();

  const resumed = scratch();
  writeLegacy(path.join(resumed, 'activity.jsonl'), lines);
  const store = newStore(resumed);

  const partial = await store.migrate({ chunkRows: 3, maxChunks: 1 });
  assert.equal(partial.state, 'running');
  assert.equal(partial.state === 'running' ? partial.done : -1, 3, 'the first chunk should have committed exactly 3 rows');
  assert.equal(store.health().entries, 3, 'a stopped migration keeps what it committed');
  assert.equal(store.list(10).length, 3, 'the page can read what has arrived so far');

  const finished = await store.migrate({ chunkRows: 3 });
  assert.equal(finished.state, 'done');
  assert.equal(store.health().entries, 10);
  assert.deepEqual(store.list(10), reference.list(10), 'resuming produced different rows than one uninterrupted run');
});

test('a lost progress counter re-walks the file and writes nothing twice', async () => {
  const directory = scratch();
  const file = path.join(directory, 'activity.jsonl');
  writeLegacy(file, [line(1, 'a'), line(2, 'b'), line(3, 'c')]);

  const store = newStore(directory);
  await store.migrate();
  assert.equal(store.health().entries, 3);

  // Simulate the one failure the transaction cannot cover: the counter is gone while the rows survive.
  // The store must re-walk from the start, recognise its own rows by line number and hash, and add none.
  const sqlite = (process as unknown as { getBuiltinModule?: (id: string) => { DatabaseSync: new (file: string) => {
    exec(sql: string): void;
    prepare(sql: string): { run(...parameters: unknown[]): unknown };
    close(): void;
  } } }).getBuiltinModule?.('node:sqlite');
  assert.ok(sqlite, 'node:sqlite should be available in the test runtime');
  const database = new sqlite.DatabaseSync(path.join(directory, 'activity.db'));
  database.prepare('DELETE FROM meta WHERE key = ?').run('migration.done');
  database.close();

  const again = await store.migrate();
  assert.equal(again.state, 'done');
  assert.equal(store.health().entries, 3, 're-walking wrote duplicate rows');
  assert.deepEqual(store.list(10).map((entry) => entry.label), ['c', 'b', 'a']);
});

test('a source file that changed mid-migration stops the run and keeps the rows', async () => {
  const directory = scratch();
  const file = path.join(directory, 'activity.jsonl');
  writeLegacy(file, [line(1, 'a'), line(2, 'b'), line(3, 'c'), line(4, 'd')]);

  const store = newStore(directory);
  const partial = await store.migrate({ chunkRows: 2, maxChunks: 1 });
  assert.equal(partial.state, 'running');
  assert.equal(store.health().entries, 2);

  // Someone appended to the log while the migration was paused. Line numbers now mean something else.
  appendFileSync(file, `${line(99, 'arrived late')}\n`);

  const failed = await store.migrate();
  assert.equal(failed.state, 'failed');
  assert.match(failed.state === 'failed' ? failed.reason : '', /变了/);
  assert.equal(store.health().entries, 2, 'a failed run must not overwrite or extend what it had committed');
});

test('an undo restores entries with their original times, not the moment of the undo', () => {
  const directory = scratch();
  const store = newStore(directory);
  store.append({ kind: 'navigate', label: 'a', at: 10 });
  store.append({ kind: 'tool', label: 'b', detail: 'why', ok: false, at: 20 });
  const snapshot = store.list();
  store.clear();
  assert.equal(store.list().length, 0);

  assert.equal(store.restore(snapshot), 2);
  const restored = store.list();
  assert.deepEqual(restored.map((entry) => entry.label), ['b', 'a'], 'the restored order is not the old order');
  assert.deepEqual(restored.map((entry) => entry.at), [20, 10], 'the undo rewrote the times');
});

test('an undo after new activity keeps the new entry and the restored ones', () => {
  const directory = scratch();
  const store = newStore(directory);
  store.append({ kind: 'navigate', label: 'a', at: 10 });
  store.append({ kind: 'tool', label: 'b', at: 20 });
  const snapshot = store.list();
  store.clear();
  store.append({ kind: 'download', label: 'new', at: 30 });
  assert.equal(store.restore(snapshot), 2);
  const labels = store.list().map((entry) => entry.label);
  assert.equal(labels.includes('new'), true, 'the undo deleted activity that happened after the clear');
  assert.equal(labels.filter((label) => label === 'a').length, 1);
  assert.equal(labels.filter((label) => label === 'b').length, 1);
});

test('a prune failure after commit is not reported as a failed restore', () => {
  const directory = scratch();
  const store = newStore(directory);
  store.append({ kind: 'navigate', label: 'a', at: 10 });
  const snapshot = store.list();
  store.clear();
  // Housekeeping failing after COMMIT must not make the caller clear a snapshot that is already back.
  const interior = store as unknown as { prune: () => void };
  interior.prune = () => {
    throw new Error('prune failed');
  };
  assert.equal(store.restore(snapshot), 1);
  assert.deepEqual(store.list().map((entry) => entry.label), ['a']);
});

test('clearing does not resurrect the old file on the next start', async () => {
  const directory = scratch();
  writeLegacy(path.join(directory, 'activity.jsonl'), [line(1, 'a'), line(2, 'b')]);

  const store = newStore(directory);
  await store.migrate();
  assert.equal(store.health().entries, 2);

  store.clear();
  assert.equal(store.health().entries, 0);

  const afterRestart = newStore(directory);
  const state = await afterRestart.migrate();
  assert.equal(state.state, 'done');
  assert.equal(afterRestart.health().entries, 0, 'cleared history came back from the legacy file');
  assert.equal(afterRestart.health().legacy.consumed, true);
});

test('a file that is not a database is reported, kept, and never read as an empty log', () => {
  const directory = scratch();
  const database = path.join(directory, 'activity.db');
  const garbage = 'this is not a database, it is a byte string that happens to end in .db';
  writeFileSync(database, garbage);

  const store = newStore(directory);
  const health = store.health();
  assert.equal(health.ok, false);
  assert.equal(health.available, true, 'the driver is there; the file is what is wrong');
  assert.equal(health.database.corrupt, true);
  assert.ok(health.reason.length > 0, 'a corrupt store must say why, not just return nothing');
  assert.deepEqual(store.list(), []);
  assert.equal(store.append({ kind: 'navigate', label: 'during-corruption', at: 1 }), null);
  assert.equal(readFileSync(database, 'utf8'), garbage, 'the corrupt file must be left exactly as it was found');
});

test('a store that cannot be created reports the failure instead of pretending to record', () => {
  const directory = scratch();
  const blocker = path.join(directory, 'blocker');
  writeFileSync(blocker, 'a file where a directory would have to be');

  const store = tracked(new ActivityStore({ database: path.join(blocker, 'activity.db'), legacy: path.join(directory, 'absent.jsonl') }));
  assert.equal(store.append({ kind: 'navigate', label: 'goes-nowhere', at: 1 }), null);
  const health = store.health();
  assert.equal(health.ok, false);
  assert.match(health.reason, /无法创建|写入失败|无法作为数据库打开/);
});

test('a runtime without node:sqlite still opens and says so', () => {
  const directory = scratch();
  // `__dirname` rather than `import.meta.url`: the test tree is compiled to CommonJS, where `import.meta`
  // is not available at all (TS1470). The compiled store sits beside the compiled test's parent directory.
  const compiled = pathToFileURL(path.join(__dirname, '..', 'src', 'main', 'activity-store.js')).href;
  const script = `
    delete process.getBuiltinModule
    const imported = await import(${JSON.stringify(compiled)})
    const ActivityStore = imported.ActivityStore ?? imported.default.ActivityStore
    const store = new ActivityStore({ database: ${JSON.stringify(path.join(directory, 'activity.db'))}, legacy: ${JSON.stringify(path.join(directory, 'activity.jsonl'))} })
    const health = store.health()
    process.stdout.write(JSON.stringify({
      ok: health.ok,
      available: health.available,
      reason: health.reason,
      listed: store.list().length,
      appended: store.append({ kind: 'navigate', label: 'x', at: 1 }),
    }))
  `;
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', script], { encoding: 'utf8' });
  const health = JSON.parse(output) as { ok: boolean; available: boolean; reason: string; listed: number; appended: unknown };
  assert.equal(health.ok, false);
  assert.equal(health.available, false);
  assert.match(health.reason, /node:sqlite/);
  assert.equal(health.listed, 0);
  assert.equal(health.appended, null);
  assert.equal(existsSync(path.join(directory, 'activity.db')), false, 'a missing driver must not create a database file');
});

test('constructing the store touches no file, so startup cost is not the log size', () => {
  const directory = scratch();
  const legacy = path.join(directory, 'activity.jsonl');
  mkdirSync(path.join(directory, 'ready'), { recursive: true });
  // A directory where a file is expected: any read on the startup path would throw here.
  mkdirSync(legacy);

  const store = tracked(new ActivityStore({ database: path.join(directory, 'ready', 'activity.db'), legacy }));
  const health = store.health();
  assert.equal(health.migration.state, 'idle', 'nothing was migrated before anyone asked');
  assert.equal(health.legacy.present, true);
});

test('a missing legacy file is a finished migration, not a failure', async () => {
  const directory = scratch();
  const store = newStore(directory);
  const state = await store.migrate();
  assert.equal(state.state, 'done');
  assert.equal(state.state === 'done' ? state.total : -1, 0);
  assert.equal(store.health().entries, 0);
  assert.equal(store.health().ok, true, 'a browser with no history yet is healthy');
});
