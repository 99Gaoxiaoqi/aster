/**
 * @kind detection
 *
 * The file layer under the stores: what happens on disk when a store file is unreadable, and what happens
 * when a write stops halfway.
 *
 * Every assertion is about bytes on disk rather than about a returned value, because the returned value is
 * exactly what the old code got right. `catch { return defaults }` produced a perfectly plausible object;
 * what it did not do was leave the user a copy of what they had. So the tests here check the directory:
 * a `.corrupt-` file exists, its bytes are the original bytes, and the normal path still works after.
 *
 * A temp directory per test, no Electron, no userData: this layer must be provable without an app around it.
 */
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { after } from 'node:test';

/**
 * Scratch directories are tracked and removed when the run ends.
 *
 * This file used to create a directory per test and never delete one: a full suite left hundreds of empty
 * folders in %TEMP%, and nothing went red about it. Litter is not a result, and a cleanup that fails must
 * not turn a green run red - hence the swallowed error.
 */
const createdDirs: string[] = [];
const scratchDir = (prefix: string): string => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
};

after(() => {
  for (const dir of createdDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Litter, not a result.
    }
  }
});

import {
  readJsonFile,
  writeJsonFileAtomic,
  type JsonFileRead,
  type StoreFileOps,
} from '../src/main/store-file';

/** A fresh directory per test, so a leftover backup from one test can never make another pass. */
const fresh = (): { dir: string; file: string } => {
  const dir = scratchDir('aster-store-file-');
  return { dir, file: path.join(dir, 'state.json') };
};

const backupsIn = (dir: string): string[] => readdirSync(dir).filter((name) => name.includes('.corrupt-'));

const leftovers = (dir: string): string[] => readdirSync(dir).filter((name) => name.endsWith('.tmp'));

const recovered = <T>(result: JsonFileRead<T>): Extract<JsonFileRead<T>, { ok: 'recovered' }> => {
  assert.equal(result.ok, 'recovered', 'expected the read to be reported as recovered');
  if (result.ok !== 'recovered') throw new Error('unreachable');
  return result;
};

type Shape = { items: string[] };

const parseShape = (raw: unknown): Shape => {
  if (typeof raw !== 'object' || raw === null) throw new Error('not an object');
  const items = (raw as { items?: unknown }).items;
  if (!Array.isArray(items) || items.some((entry) => typeof entry !== 'string')) throw new Error('items must be strings');
  return { items: items as string[] };
};

test('a file that was never written is missing, not a recovery, and leaves no backup behind', () => {
  const { dir, file } = fresh();

  const result = readJsonFile(file, parseShape, { items: [] });

  assert.deepEqual(result, { ok: 'missing', value: { items: [] } });
  // The distinction is the product decision: "you have no bookmarks" and "your bookmarks could not be
  // read" are different sentences, and a store that cannot tell them apart will overwrite the second.
  assert.deepEqual(backupsIn(dir), [], 'nothing was there to back up, so nothing should have been created');
  assert.equal(existsSync(file), false, 'reading must not create the file it read');
});

test('a good file reads, and the caller gets what the parser returned rather than the raw JSON', () => {
  const { file } = fresh();
  writeFileSync(file, JSON.stringify({ items: ['a', 'b'], extra: 'ignored' }), 'utf8');

  const result = readJsonFile(file, parseShape, { items: [] });

  assert.deepEqual(result, { ok: 'read', value: { items: ['a', 'b'] } });
});

test('a file that will not parse comes back as recovered, with a backup holding the original bytes', () => {
  const { dir, file } = fresh();
  const broken = '{"items": ["https://example.com", "half a fi';
  writeFileSync(file, broken, 'utf8');

  const result = recovered(readJsonFile(file, parseShape, { items: [] }));

  assert.deepEqual(result.value, { items: [] }, 'the store still starts, with the fallback');
  assert.equal(typeof result.reason, 'string');
  assert.notEqual(result.reason, '', 'a recovery with no reason is indistinguishable from the silent version');
  assert.notEqual(result.backup, null, 'the caller must be told where the copy went');
  assert.equal(result.backup, path.join(dir, path.basename(result.backup as string)));
  assert.equal(existsSync(result.backup as string), true, 'the backup path has to be a real file, not a promise');
  assert.equal(readFileSync(result.backup as string, 'utf8'), broken, 'exactly the bytes that were there');
});

test('the backup is the original bytes, not something re-serialized on the way out', () => {
  const { file } = fresh();
  // Unreadable JSON that a re-serializer would also rewrite: odd spacing, a duplicate key, and a second
  // document after the first (the two together are what make `JSON.parse` refuse it) — plus a trailing
  // newline that only a byte copy keeps.
  const original = '{ "items" : ["a"],\n   "items": ["a", "b"] }\n\n{"second": true}\n';
  writeFileSync(file, original, 'utf8');

  const result = recovered(readJsonFile(file, parseShape, { items: [] }));

  const backupBytes = readFileSync(result.backup as string);
  assert.equal(backupBytes.equals(Buffer.from(original, 'utf8')), true, 'byte for byte, or it is not the user\'s file');
  assert.equal(backupBytes.toString('utf8').endsWith('{"second": true}\n'), true, 'the tail survives too');
});

test('a valid file that the parser rejects is corrupt as well, and is backed up too', () => {
  const { file } = fresh();
  // Parses as JSON; `items` is an object, so the shape check refuses it. Backing up only syntax errors
  // would let this file be silently replaced by [] on the next write.
  const wrongShape = '{"items": {"a": 1}}';
  writeFileSync(file, wrongShape, 'utf8');

  const result = recovered(readJsonFile(file, parseShape, { items: [] }));

  assert.deepEqual(result.value, { items: [] });
  assert.match(result.reason, /校验/);
  assert.equal(readFileSync(result.backup as string, 'utf8'), wrongShape);
});

test('the backup is made before the caller can write, so a damaged file is never the only copy', () => {
  const { dir, file } = fresh();
  const broken = '{"items": [';
  writeFileSync(file, broken, 'utf8');

  // The store's actual life cycle: load (gets the fallback), then save. The save replaces the original
  // path; the old bytes must already be somewhere else by then.
  const result = recovered(readJsonFile(file, parseShape, { items: [] }));
  writeJsonFileAtomic(file, { items: ['new'] });

  const copies = backupsIn(dir);
  assert.equal(copies.length, 1, 'one backup, made during the read');
  assert.equal(readFileSync(path.join(dir, copies[0]), 'utf8'), broken, 'the pre-write bytes are what survived');
  assert.deepEqual(readJsonFile(file, parseShape, { items: [] }), { ok: 'read', value: { items: ['new'] } });
  assert.notEqual(result.backup, null);
});

test('two damaged reads in the same millisecond get separate backups', () => {
  const { dir, file } = fresh();
  const frozen = { now: () => 1_767_000_000_000 };

  writeFileSync(file, 'first bytes', 'utf8');
  const first = recovered(readJsonFile(file, parseShape, { items: [] }, { ops: frozen }));

  writeFileSync(file, 'second bytes', 'utf8');
  const second = recovered(readJsonFile(file, parseShape, { items: [] }, { ops: frozen }));

  assert.notEqual(first.backup, second.backup, 'a second loss must not overwrite the record of the first');
  assert.equal(readFileSync(first.backup as string, 'utf8'), 'first bytes');
  assert.equal(readFileSync(second.backup as string, 'utf8'), 'second bytes');
  assert.equal(backupsIn(dir).length, 2);
});

test('a damaged file is reported through the callback as well as the return value', () => {
  const { file } = fresh();
  writeFileSync(file, 'not json at all', 'utf8');
  const seen: string[] = [];

  const result = recovered(
    readJsonFile(file, parseShape, { items: [] }, { onCorrupt: (corrupt) => seen.push(String(corrupt.backup)) }),
  );

  assert.deepEqual(seen, [result.backup], 'the callback and the return value must name the same copy');
});

test('a file that exists but cannot be read is reported as recovered with no backup, not as missing', () => {
  const { file } = fresh();
  writeFileSync(file, '{"items": []}', 'utf8');
  const unreadable: Partial<StoreFileOps> = {
    readBytes: () => {
      throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    },
  };

  const result = recovered(readJsonFile(file, parseShape, { items: [] }, { ops: unreadable }));

  assert.deepEqual(result.value, { items: [] });
  assert.equal(result.backup, null, 'there were no bytes to copy; saying otherwise would be a lie');
  assert.match(result.reason, /EBUSY/);
});

test('a byte-order mark is not corruption', () => {
  const { dir, file } = fresh();
  writeFileSync(file, '\ufeff{"items": ["a"]}', 'utf8');

  const result = readJsonFile(file, parseShape, { items: [] });

  assert.deepEqual(result, { ok: 'read', value: { items: ['a'] } }, 'a file touched by Notepad is still the user\'s file');
  assert.deepEqual(backupsIn(dir), []);
});

test('an atomic write leaves the right content and no temporary file behind', () => {
  const { dir, file } = fresh();
  mkdirSync(path.dirname(file), { recursive: true });

  writeJsonFileAtomic(file, { items: ['a', 'b'] });

  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { items: ['a', 'b'] });
  assert.equal(readFileSync(file, 'utf8').endsWith('\n'), true, 'a trailing newline keeps the file diffable');
  assert.deepEqual(leftovers(dir), [], 'the temp name is only ever a name nobody reads');
  assert.deepEqual(readJsonFile(file, parseShape, { items: [] }), { ok: 'read', value: { items: ['a', 'b'] } });
});

/**
 * Skipped on Windows, and that skip is the interesting part.
 *
 * Windows synthesises `stat().mode`: it reports something like 0666 whatever the file's actual access
 * control says, and `chmod` only toggles the read-only bit. So an assertion on the mode read back from disk
 * cannot distinguish "0600 was honoured" from "0600 was ignored" - it would be red forever on our own target
 * platform, or (worse) it would be relaxed into a test that always passes.
 *
 * The behaviour is still covered, through an observable instead of a read-back: `tests/settings-mode.test.ts`
 * injects file operations and asserts that the *requested* mode is 0600 on every write, including the very
 * first one where there is no existing file to inherit from. On Windows that is the strongest claim available:
 * we can prove what was asked for, not what the filesystem did with it. The handover says so in those words.
 *
 * Skipped on win32 **unconditionally**, not "when the environment is unsuitable": our main target is Windows,
 * so this line means the read-back is never checked where it matters most.
 */
test('writing over an existing file keeps its permissions rather than widening them', { skip: process.platform === 'win32' }, () => {
  const { file } = fresh();
  writeFileSync(file, '{"items": []}', { encoding: 'utf8', mode: 0o600 });

  writeJsonFileAtomic(file, { items: ['secret'] });

  // The settings file holds an API key and is 0600. An atomic write that recreates it with the default
  // mode would be a privacy bug wearing a correctness fix as a disguise.
  assert.equal(statSync(file).mode & 0o777, 0o600);
});

test('a target that cannot be renamed over keeps what was there and leaves no temp file', () => {
  const { dir, file } = fresh();
  // A directory wearing the file's name: rename must fail, and the write must fail loudly rather than
  // pretend. What must not happen is the existing thing being damaged on the way to the failure.
  mkdirSync(file);
  const inside = path.join(file, 'keep.txt');
  writeFileSync(inside, 'do not touch', 'utf8');

  assert.throws(() => writeJsonFileAtomic(file, { items: ['x'] }), 'a write that did not land cannot be silent');

  assert.equal(statSync(file).isDirectory(), true, 'the target is still the directory it was');
  assert.equal(readFileSync(inside, 'utf8'), 'do not touch', 'nothing inside it was disturbed');
  assert.deepEqual(leftovers(dir), [], 'the half-written temp file is cleaned up, not left for the next reader');
});

test('a rename that fails once is retried, because a scanner holding the file is not a lost setting', () => {
  const { file } = fresh();
  writeFileSync(file, JSON.stringify({ items: ['old'] }), 'utf8');
  let attempts = 0;
  const flaky: Partial<StoreFileOps> = {
    rename: (from, to) => {
      attempts += 1;
      if (attempts === 1) {
        // The Windows case: EPERM for a few tens of milliseconds while something else has the file open.
        throw Object.assign(new Error('EPERM: operation not permitted, rename'), { code: 'EPERM' });
      }
      // The retry has to move the same temp file onto the same target, not a new one.
      assert.equal(to, file);
      writeFileSync(to, readFileSync(from));
    },
  };

  writeJsonFileAtomic(file, { items: ['new'] }, { ops: flaky });

  assert.equal(attempts, 2, 'exactly one retry: enough for a scanner, short enough to report a real problem');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { items: ['new'] });
});

test('a rename that never succeeds throws, and the old file is untouched', () => {
  const { dir, file } = fresh();
  const old = JSON.stringify({ items: ['old'] }, null, 2) + '\n';
  writeFileSync(file, old, 'utf8');
  let attempts = 0;
  const broken: Partial<StoreFileOps> = {
    rename: () => {
      attempts += 1;
      throw Object.assign(new Error('EBUSY: resource busy or locked'), { code: 'EBUSY' });
    },
  };

  assert.throws(() => writeJsonFileAtomic(file, { items: ['new'] }, { ops: broken }), /EBUSY/);

  assert.equal(attempts, 2, 'one attempt plus one retry, then the error goes to the caller');
  assert.equal(readFileSync(file, 'utf8'), old, 'a failed write must not be a partial write');
  assert.deepEqual(leftovers(dir), [], 'no orphan temp file pretending a write happened');
});

test('a write that dies mid-way leaves the previous value readable', () => {
  const { file } = fresh();
  writeFileSync(file, JSON.stringify({ items: ['survivor'] }), 'utf8');
  // Dying between "temp file written" and "renamed": the crash version of the same hazard.
  const dies: Partial<StoreFileOps> = {
    rename: () => {
      throw new Error('process is going away');
    },
  };

  assert.throws(() => writeJsonFileAtomic(file, { items: ['replacement'] }, { ops: dies }));

  assert.deepEqual(readJsonFile(file, parseShape, { items: [] }), { ok: 'read', value: { items: ['survivor'] } });
});
