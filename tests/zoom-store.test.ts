/**
 * @kind regression
 *
 * The zoom map's job is to be boring: remember one number per site, lose nothing else, and never let a
 * file on disk decide something the arithmetic would refuse.
 *
 * The four states worth covering, all file-on-disk states rather than API states: no file, a file with
 * a level, a file somebody edited by hand, and a file that was being written when the app died. The
 * question in each case is the same - what does the user see next time - and the answer has to be
 * either the stored number or 100%, never a crash and never an unreadable page.
 *
 * Restart is simulated by constructing a second store over the same path. That is not the same thing as
 * quitting the app - it is the part of it that can be checked here, and saying so is better than
 * calling it "verified across restarts".
 */
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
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

import { ZoomStore, sanitizeZoomLevels } from '../src/main/zoom-store';
import { ZOOM_MAX, ZOOM_MIN } from '../src/main/zoom';

const scratch = (): string => scratchDir('aster-zoom-');

const storeAt = (file: string): ZoomStore => new ZoomStore(file);

test('a missing file is not an error, it is 100% everywhere', () => {
  const file = path.join(scratch(), 'zoom.json');
  const store = storeAt(file);
  assert.equal(store.levelFor('https://example.com/a'), 1);
  assert.deepEqual(store.all(), {});
  assert.equal(existsSync(file), false, 'reading must not create the file');
});

test('a level survives a restart, and only its own site sees it', () => {
  const file = path.join(scratch(), 'zoom.json');
  storeAt(file).setLevel('https://example.com/deep/page', 1.5);

  const reopened = storeAt(file);
  assert.equal(reopened.levelFor('https://example.com/other'), 1.5, 'a sibling path lost the level');
  assert.equal(reopened.levelFor('https://other.test/'), 1);
  assert.deepEqual(reopened.all(), { 'https://example.com': 1.5 });
});

test('a stored level is clamped, so a hand-edited file cannot make a page unreadable', () => {
  const file = path.join(scratch(), 'zoom.json');
  writeFileSync(file, JSON.stringify({ 'https://example.com': 99, 'https://small.test': 0.01 }), 'utf8');

  const store = storeAt(file);
  assert.equal(store.levelFor('https://example.com'), ZOOM_MAX);
  assert.equal(store.levelFor('https://small.test'), ZOOM_MIN);
});

test('entries that cannot mean anything are dropped, not repaired into something else', () => {
  const file = path.join(scratch(), 'zoom.json');
  writeFileSync(
    file,
    JSON.stringify({
      'https://ok.test': 1.25,
      'aster://history': 2, // internal pages are never looked up by url
      'https://stringy.test': '2', // not a number
      'https://nan.test': null,
      'not a url': 3,
    }),
    'utf8',
  );

  const store = storeAt(file);
  assert.deepEqual(store.all(), { 'https://ok.test': 1.25 }, 'a file entry that cannot be used was kept anyway');
});

test('a truncated file reads as "nothing remembered" instead of throwing on startup', () => {
  const file = path.join(scratch(), 'zoom.json');
  writeFileSync(file, '{ "https://example.com": 1.5', 'utf8');

  const store = storeAt(file);
  assert.deepEqual(store.all(), {});
  assert.equal(store.levelFor('https://example.com'), 1);
});

test('setting 100% removes the entry, so the file lists only sites that were zoomed', () => {
  const file = path.join(scratch(), 'zoom.json');
  const store = storeAt(file);
  store.setLevel('https://example.com', 1.5);
  assert.deepEqual(Object.keys(store.all()), ['https://example.com']);

  assert.equal(store.setLevel('https://example.com', 1), 1);
  assert.deepEqual(store.all(), {}, '100% left an entry behind, so the file accumulates rows meaning nothing');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), {}, 'the file on disk still has the entry');
});

test('setLevel returns what was kept, not what was asked for', () => {
  const store = storeAt(path.join(scratch(), 'zoom.json'));
  assert.equal(store.setLevel('https://example.com', 99), ZOOM_MAX);
  assert.equal(store.levelFor('https://example.com'), ZOOM_MAX);
  assert.equal(store.levelFor('aster://history'), 1, 'internal pages must not be stored');
});

test('no temp file is left behind by a write', () => {
  const dir = scratch();
  const file = path.join(dir, 'zoom.json');
  storeAt(file).setLevel('https://example.com', 1.5);
  assert.deepEqual(
    require('node:fs').readdirSync(dir).filter((name: string) => name.endsWith('.tmp')),
    [],
  );
});

test('the sanitiser keeps the first entries when the map is longer than the cap', () => {
  const many: Record<string, number> = {};
  for (let index = 0; index < 900; index += 1) many['https://site' + index + '.test'] = 1.2;
  assert.equal(Object.keys(sanitizeZoomLevels(many)).length, 500);
});
