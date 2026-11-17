/**
 * @kind detection
 *
 * The settings file holds a provider key, so the mode it is written with is not a detail.
 *
 * It is asserted here through an injected recorder rather than by reading the mode back from disk. On
 * Windows `stat().mode` reports roughly 0666 regardless of what was requested, so an on-disk assertion would
 * be either permanently red here or a green ornament. The recorder sees the value the store actually asked
 * for, on every platform, and it goes red the moment somebody removes the injection - which is exactly how
 * this was lost the first time: the write path was moved to a shared layer and inherited its default.
 */
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test, { after } from 'node:test';

import { SettingsStore } from '../src/main/settings-store';
import { nodeStoreFileOps } from '../src/main/store-file';

/** Every scratch directory this file creates, removed when the run ends. */
const createdDirs: string[] = [];

const fresh = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aster-mode-'));
  createdDirs.push(dir);
  return path.join(dir, 'settings.json');
};

after(() => {
  for (const dir of createdDirs) {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // Litter, not a result: a directory that will not delete must not turn a green run red.
    }
  }
});

test('the settings file is written 0600 on the first save, not inherited from the system default', () => {
  const requested: Array<number | undefined> = [];
  const store = new SettingsStore(fresh(), {
    writeBytes: (file, bytes, mode) => {
      requested.push(mode);
      nodeStoreFileOps.writeBytes(file, bytes, mode);
    },
  });

  store.patch({ restoreSession: false });

  assert.ok(requested.length > 0, 'the store never wrote, so this proves nothing');
  assert.deepEqual(
    requested.filter((mode) => mode !== 0o600),
    [],
    'every write must ask for 0600; a missing mode means "whatever the system does", which is 0644 on a fresh file',
  );
});

test('a fresh install still asks for 0600, when there is no existing mode to inherit', () => {
  const file = fresh();
  assert.equal(nodeStoreFileOps.exists(file), false, 'the premise: nothing to inherit from yet');

  const requested: Array<number | undefined> = [];
  const store = new SettingsStore(file, {
    writeBytes: (target, bytes, mode) => {
      requested.push(mode);
      nodeStoreFileOps.writeBytes(target, bytes, mode);
    },
  });

  store.patch({ restoreSession: false });

  // This is the exact shape of the original defect: with no existing file the shared layer would pass the
  // system default, and the very first settings.json would be world-readable. The value has to be decided by
  // the caller, not inferred from a file that does not exist yet.
  assert.deepEqual(requested, [0o600], 'the first write must ask for 0600 explicitly');
});
