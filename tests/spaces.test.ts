/**
 * @kind regression
 *
 * Spaces and pins: what survives a restart, what is refused, and what cannot be lost.
 *
 * The interesting cases are all "the user did something reasonable and the store has to keep it
 * reasonable": removing the space they are standing in, renaming two spaces to the same name, pinning a
 * page twice, or switching away from a space whose tab list contains something unusable. Each has one
 * answer that keeps the app renderable and one that produces a state the UI cannot draw.
 *
 * Restart is simulated by constructing a second store over the same path. That is the part of "survives
 * a restart" that can be checked without Electron, and the report says so rather than calling it verified.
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

import { SPACE_COLOURS, SpacesStore, sanitizeSpaces } from '../src/main/spaces-store';

const file = (): string => path.join(scratchDir('aster-spaces-'), 'spaces.json');

test('a missing file is one default space, and reading does not create it', () => {
  const target = file();
  const store = new SpacesStore(target);
  const state = store.state();

  assert.equal(state.spaces.length, 1, 'a browser with no spaces is a state the ui cannot draw');
  assert.equal(state.activeSpaceId, state.spaces[0].id);
  assert.deepEqual(state.pins, []);
  assert.equal(existsSync(target), false);
});

test('two spaces each keep their own tabs across a restart', () => {
  const target = file();
  const store = new SpacesStore(target);
  const first = store.activeSpace();
  const second = store.create('Work', 'green');

  store.remember(first.id, ['https://a.example/', 'https://b.example/'], 1);
  store.activate(second.id);
  store.remember(second.id, ['https://c.example/'], 0);

  const reopened = new SpacesStore(target);
  const state = reopened.state();
  assert.equal(state.activeSpaceId, second.id, 'the active space did not survive the restart');
  assert.deepEqual(state.spaces.find((space) => space.id === first.id)?.tabs, ['https://a.example/', 'https://b.example/']);
  assert.deepEqual(state.spaces.find((space) => space.id === second.id)?.tabs, ['https://c.example/']);
  assert.equal(state.spaces.find((space) => space.id === first.id)?.activeIndex, 1);
});

test('renaming to an existing name is allowed, because names are not identities', () => {
  const store = new SpacesStore(file());
  const first = store.activeSpace();
  const second = store.create('Work');
  const renamed = store.rename(second.id, first.name);

  assert.equal(renamed?.name, first.name);
  assert.equal(store.state().spaces.length, 2, 'two spaces with one name must both still exist');
  assert.notEqual(first.id, second.id);
});

test('the last space cannot be removed, and removing the active one picks another', () => {
  const store = new SpacesStore(file());
  const only = store.activeSpace();
  assert.equal(store.remove(only.id), false, 'removing the last space would leave the ui with nothing to draw');
  assert.equal(store.state().spaces.length, 1);

  const second = store.create('Two');
  store.activate(second.id);
  assert.equal(store.remove(second.id), true);
  assert.equal(store.state().activeSpaceId, store.state().spaces[0].id, 'removing the active space left a dangling active id');
});

test('a pin is added once per url, and removing it is durable', () => {
  const target = file();
  const store = new SpacesStore(target);
  const pin = store.addPin('https://example.com/', 'Example');

  assert.ok(pin !== null);
  assert.equal(store.addPin('https://example.com/', 'Example again'), null, 'the same url was pinned twice');
  assert.equal(new SpacesStore(target).state().pins.length, 1);

  assert.equal(store.removePin(pin.id), true);
  assert.equal(store.removePin(pin.id), false);
  assert.deepEqual(new SpacesStore(target).state().pins, []);
});

test('a hand-edited file cannot produce two spaces with one id or a dangling active id', () => {
  const state = sanitizeSpaces({
    spaces: [
      { id: 'a', name: 'A', colour: 'mint', tabs: ['https://x.example/'], activeIndex: 0 },
      { id: 'a', name: 'Duplicate', colour: 'nope', tabs: [], activeIndex: 0 },
      { id: 'BAD ID', name: 'Bad', colour: 'sky', tabs: [], activeIndex: 0 },
      { id: 'c', name: 'C', colour: 'not-a-colour', tabs: [], activeIndex: 0 },
    ],
    activeSpaceId: 'missing',
    pins: [{ id: 'p1', url: 'https://x.example/', title: 'x' }, { id: 'p2', url: 'https://x.example/', title: 'dup' }],
  });

  assert.deepEqual(state.spaces.map((space) => space.id), ['a', 'c'], 'an unknown colour must not drop the space itself');
  assert.equal(state.spaces[1].colour, SPACE_COLOURS[0], 'an unknown colour must be replaced with the default, not kept');
  assert.equal(state.activeSpaceId, 'a', 'a dangling active id must fall back to an existing space');
  assert.equal(state.spaces[0].colour, 'mint', 'a known colour must be kept');
  assert.equal(state.pins.length, 1, 'the same url must not be pinned twice');
});

test('an out-of-range active index is clamped instead of pointing past the tabs', () => {
  const state = sanitizeSpaces({ spaces: [{ id: 'a', name: 'A', colour: 'blue', tabs: ['https://x.example/'], activeIndex: 9 }], activeSpaceId: 'a' });
  assert.equal(state.spaces[0].activeIndex, 0);
});

test('remembering tabs drops entries that are not urls, rather than failing the whole list', () => {
  const store = new SpacesStore(file());
  const space = store.activeSpace();
  const remembered = store.remember(space.id, ['https://ok.example/', '', '   ', 'x'.repeat(4000)], 0);

  assert.deepEqual(remembered?.tabs, ['https://ok.example/'], 'one bad entry must not take the good ones with it');
});

test('a truncated file reads as one default space instead of throwing at startup', () => {
  const target = file();
  writeFileSync(target, '{"spaces":[{"id":"a","name":"hal', 'utf8');
  const state = new SpacesStore(target).state();
  assert.equal(state.spaces.length, 1);
  assert.equal(state.activeSpaceId, state.spaces[0].id);
});

test('no temp file is left behind, and the file holds what was saved', () => {
  const dir = scratchDir('aster-spaces-');
  const target = path.join(dir, 'spaces.json');
  new SpacesStore(target).create('Work', 'iris');

  assert.ok(readFileSync(target, 'utf8').includes('Work'));
  assert.deepEqual(
    require('node:fs').readdirSync(dir).filter((name: string) => name.endsWith('.tmp')),
    [],
  );
});
