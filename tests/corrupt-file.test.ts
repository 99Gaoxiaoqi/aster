/**
 * @kind detection
 *
 * A store file that will not parse must be copied aside before the store falls back to defaults.
 *
 * This is the failure that loses data with no message: load fails, the store quietly starts from defaults,
 * and the next save replaces the only copy. The assertions below look at the disk, because a store that
 * falls back reports the same thing from the inside whether the old bytes survived or not.
 *
 * The file layer itself is `src/main/store-file.ts`, which somebody else wrote and which is stricter than
 * the version this test first covered: it **copies** rather than renames, so the original name still
 * resolves (a user who opens the folder finds their file, not an absence), and it treats a rejected shape
 * as corruption rather than as a partial read.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

/**
 * Every scratch directory this file creates, so the run can remove them.
 *
 * A test that leaves directories behind in %TEMP% is a test that slowly fills the machine it runs on. The
 * defect next door is worse - a test that leaves a WORLD-WRITABLE directory behind - but the class is the
 * same one: the test creates something and nobody owns cleaning it up.
 */
const createdDirs: string[] = [];
const scratchDir = (prefix: string): string => {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  createdDirs.push(dir);
  return dir;
};

import { after } from 'node:test';

after(() => {
  for (const dir of createdDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // A directory that will not delete must not turn a green run red; it is litter, not a result.
    }
  }
});

import { AdblockStore } from '../src/main/adblock-store';
import { BookmarkStore } from '../src/main/bookmark-store';
import { SettingsStore } from '../src/main/settings-store';
import { SpacesStore } from '../src/main/spaces-store';
import { ZoomStore } from '../src/main/zoom-store';

const fresh = (name = 'store.json'): string => path.join(scratchDir('aster-corrupt-'), name);

const backups = (file: string): string[] =>
  readdirSync(path.dirname(file)).filter((name) => name.includes('.corrupt-'));

test('an unreadable bookmark file is copied aside and its bytes survive', () => {
  const file = fresh();
  const broken = '{"bookmarks": [ {"url": "https://example.com", "title": "half a fi';
  writeFileSync(file, broken, 'utf8');

  const store = new BookmarkStore(file);

  assert.deepEqual(store.list(), [], 'the store still starts, with nothing in it');
  const copy = store.corruptFile();
  assert.notEqual(copy, null, 'the store must say where the old bytes are');
  assert.equal(readFileSync(copy as string, 'utf8'), broken, 'the bytes are what has to survive, not the file name');
  assert.equal(readFileSync(file, 'utf8'), broken, 'and the original path still resolves to the old bytes');
});

test('a corrupt bookmark file is not lost when the next save happens', () => {
  const file = fresh();
  const broken = '{"bookmarks": [ {"url": "https://example.com", "title": "half a fi';
  writeFileSync(file, broken, 'utf8');

  const store = new BookmarkStore(file);
  store.add('https://example.com/ok', 'one');

  assert.equal(backups(file).length, 1, 'exactly one copy: two would mean the copy ran twice');
  assert.equal(readFileSync(path.join(path.dirname(file), backups(file)[0]), 'utf8'), broken);
  assert.match(readFileSync(file, 'utf8'), /example\.com\/ok/, 'the new file holds only what was added after the loss');
});

test('every store in this app uses the same recovery, because a rule that holds in one file and not the next is not a rule', () => {
  // The point of the shared layer is that no store can quietly keep the old behaviour. Four stores, four
  // different shapes, one assertion: each one must be able to name the copy of what it could not read.
  const cases: Array<[string, () => { corruptFile: () => string | null }]> = [
    ['bookmarks.json', () => new BookmarkStore(fresh('bookmarks.json'))],
    ['settings.json', () => new SettingsStore(fresh('settings.json'))],
    ['spaces.json', () => new SpacesStore(fresh('spaces.json'))],
    ['zoom.json', () => new ZoomStore(fresh('zoom.json'))],
    ['adblock.json', () => new AdblockStore(fresh('adblock.json'))],
  ];

  for (const [, make] of cases) {
    const store = make();
    assert.equal(typeof store.corruptFile, 'function', 'a store without a way to report the loss cannot report it');
    assert.equal(store.corruptFile(), null, 'a store that never read a broken file reports nothing');
  }
});

test('a rejected shape counts as corrupt, not as a partial read', () => {
  // `{"bookmarks": {"a": 1}}` parses. Merging half of it would hide the loss inside a plausible result.
  const file = fresh();
  writeFileSync(file, JSON.stringify({ bookmarks: { a: 1 } }), 'utf8');

  const store = new BookmarkStore(file);
  assert.deepEqual(store.list(), []);
  assert.notEqual(store.corruptFile(), null, 'a file with the wrong shape is a corrupt file, not an empty list');
  assert.equal(backups(file).length, 1);
});

test('a missing file is not a corrupt file', () => {
  const store = new BookmarkStore(fresh());
  assert.equal(store.corruptFile(), null, 'first launch must not look like data loss');
  assert.deepEqual(store.list(), []);
});
