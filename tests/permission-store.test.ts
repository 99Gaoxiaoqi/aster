import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os, { tmpdir } from 'node:os';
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
import { PermissionStore } from '../src/main/permission-store';

/** Each case gets its own file so the tests cannot see each other's grants. */
const freshStore = (): { store: PermissionStore; file: string } => {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'aster-perm-'));
  const file = path.join(dir, 'permissions.json');
  return { store: new PermissionStore(file), file };
};

test('a remembered action is remembered, and scoped to its origin', () => {
  const { store } = freshStore();
  store.remember('https://a.example', 'send');
  assert.equal(store.isRemembered('https://a.example', 'send'), true);
  assert.equal(store.isRemembered('https://b.example', 'send'), false, 'a grant must not leak to another origin');
});

test('high-risk actions are never remembered, even when asked', () => {
  const { store } = freshStore();
  store.remember('https://a.example', 'pay');
  store.remember('https://a.example', 'delete');
  assert.equal(store.isRemembered('https://a.example', 'pay'), false);
  assert.equal(store.isRemembered('https://a.example', 'delete'), false);
});

test('remembering the same pair twice leaves one decision', () => {
  const { store } = freshStore();
  store.remember('https://a.example', 'post');
  store.remember('https://a.example', 'post');
  assert.equal(store.list().length, 1);
});

test('list() is sorted by origin then action', () => {
  const { store } = freshStore();
  store.remember('https://b.example', 'submit');
  store.remember('https://a.example', 'send');
  assert.deepEqual(
    store.list().map((decision) => `${decision.origin} ${decision.action}`),
    ['https://a.example send', 'https://b.example submit'],
  );
});

test('forget removes exactly one origin/action pair', () => {
  const { store } = freshStore();
  store.remember('https://a.example', 'send');
  store.remember('https://a.example', 'post');
  store.forget('https://a.example', 'send');
  assert.equal(store.isRemembered('https://a.example', 'send'), false);
  assert.equal(store.isRemembered('https://a.example', 'post'), true);
});

test('a hand-edited file with one unusable entry keeps the usable ones', () => {
  // The store is a plain JSON file the user can edit. One bad entry must not throw away
  // the good ones: that turns a typo into "all my remembered sites are gone".
  const { store, file } = freshStore();
  writeFileSync(
    file,
    JSON.stringify({
      version: 1,
      decisions: [
        { origin: 'https://good.example', action: 'send', allowed: true, updatedAt: 1 },
        null,
        { origin: 'https://good2.example', action: 'post', allowed: true, updatedAt: 2 },
      ],
    }),
    'utf8',
  );
  assert.deepEqual(
    store.list().map((decision) => decision.origin),
    ['https://good.example', 'https://good2.example'],
  );
});

test('an unparseable file is treated as empty, not as a crash', () => {
  const { store, file } = freshStore();
  writeFileSync(file, '{ not json', 'utf8');
  assert.deepEqual(store.list(), []);
  store.remember('https://a.example', 'send');
  assert.equal(store.isRemembered('https://a.example', 'send'), true);
});

test('writing leaves no temporary file behind', () => {
  const { store, file } = freshStore();
  store.remember('https://a.example', 'send');
  const leftovers = require('node:fs')
    .readdirSync(path.dirname(file))
    .filter((name: string) => name.endsWith('.tmp'));
  assert.deepEqual(leftovers, []);
  assert.ok(existsSync(file));
  assert.match(readFileSync(file, 'utf8'), /"origin": "https:\/\/a\.example"/);
});