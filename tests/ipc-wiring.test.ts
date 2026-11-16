/**
 * @kind detection
 *
 * Both ends of every IPC channel, checked against each other.
 *
 * A channel is a promise made by two files: `ipcRenderer.invoke('aster:x')` in the preload and
 * `ipcMain.handle('aster:x')` in main. Either half alone compiles, type-checks, passes every test, and
 * throws `Error: No handler registered for 'aster:x'` the first time a user clicks the thing. That is
 * the same failure shape as a modal nobody mounts and a shortcut nobody registers - the module is
 * correct, the connection is missing - and it is the shape this batch keeps producing.
 *
 * The scan walks all of `src/main` rather than `index.ts`, because handlers already live in more than
 * one file (`browser-manager.ts` has its own). Hard-coding `index.ts` would have been the "measured the
 * wrong file" bug: green, and blind to half the surface.
 *
 * Nothing here starts a window. It reads two sets of strings and asks whether they are the same set,
 * which is exactly as much as can be claimed without running Electron - no more.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const PRELOAD = 'src/preload/index.ts';

const walk = (dir: string): string[] => {
  const absolute = path.join(REPO_ROOT, dir);
  return readdirSync(absolute, { withFileTypes: true }).flatMap((entry) => {
    const rel = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) return walk(rel);
    return /\.ts$/.test(entry.name) ? [rel] : [];
  });
};

const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8');

/** Comments mention channel names in prose, so they are not evidence that a channel exists. */
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1');

const handled = (): Set<string> => {
  const found = new Set<string>();
  for (const rel of walk('src/main')) {
    for (const match of code(read(rel)).matchAll(/ipcMain\.handle\(\s*'([^']+)'/g)) found.add(match[1]);
  }
  return found;
};

const invoked = (): Set<string> => {
  const found = new Set<string>();
  for (const match of code(read(PRELOAD)).matchAll(/ipcRenderer\.invoke\(\s*'([^']+)'/g)) found.add(match[1]);
  return found;
};

test('every channel the preload calls has a handler', () => {
  const channels = handled();
  const calls = invoked();

  // Guard against a scan that found nothing: an empty set would make the diff below vacuously empty.
  assert.ok(channels.size >= 20, 'the scan found ' + channels.size + ' handlers; if it stopped finding them this check proves nothing');
  assert.ok(calls.size >= 20, 'the scan found ' + calls.size + ' preload calls; if it stopped finding them this check proves nothing');

  const missing = [...calls].filter((channel) => !channels.has(channel)).sort();
  assert.deepEqual(
    missing,
    [],
    'the preload calls these channels but nothing in src/main handles them, so the call would reject at runtime:\n  ' +
      missing.join('\n  '),
  );
});

test('every handler has a caller, or it is dead weight', () => {
  const channels = handled();
  const preload = code(read(PRELOAD));
  const used = new Set<string>([
    ...[...preload.matchAll(/ipcRenderer\.invoke\(\s*'([^']+)'/g)].map((match) => match[1]),
    ...[...preload.matchAll(/ipcRenderer\.send\(\s*'([^']+)'/g)].map((match) => match[1]),
  ]);

  const unused = [...channels].filter((channel) => !used.has(channel)).sort();
  assert.deepEqual(
    unused,
    [],
    'these channels are handled but no preload method reaches them, so the code behind them cannot run:\n  ' +
      unused.join('\n  '),
  );
});

test('the event the renderer listens for is the event main emits', () => {
  const preload = code(read(PRELOAD));
  const listeners = [...preload.matchAll(/ipcRenderer\.on\(\s*'([^']+)'/g)].map((match) => match[1]);
  assert.ok(listeners.length >= 1, 'the preload no longer subscribes to any event; if that is intended, this check is stale');

  const mainSource = walk('src/main').map((rel) => code(read(rel))).join('\n');
  const missing = listeners.filter((channel) => !new RegExp("webContents\\.send\\(\\s*'" + channel + "'|\\.send\\(\\s*'" + channel + "'").test(mainSource));
  assert.deepEqual(
    missing,
    [],
    'the renderer listens for these events and main never emits them:\n  ' + missing.join('\n  '),
  );
});

/**
 * A channel registered twice.
 *
 * Electron throws on the second `ipcMain.handle` for the same channel - `Attempted to register a second
 * handler for 'aster:x'` - and it throws at startup, which means the window never opens. The error is
 * clear but the cause is easy to miss: two modules each believing they own the channel, both correct in
 * isolation, both tested.
 *
 * Registering once per channel is also what makes the other two checks in this file meaningful: "the
 * preload has a handler" and "the handler has a caller" are both statements about a single owner.
 */
test('no channel is registered twice', () => {
  const counts = new Map<string, string[]>()
  for (const rel of walk('src/main')) {
    for (const match of code(read(rel)).matchAll(/ipcMain\.handle\(\s*'([^']+)'/g)) {
      const owners = counts.get(match[1]) ?? []
      owners.push(rel)
      counts.set(match[1], owners)
    }
  }

  const duplicated = [...counts.entries()]
    .filter(([, owners]) => owners.length > 1)
    .map(([channel, owners]) => channel + ' in ' + owners.join(' and '))

  assert.deepEqual(
    duplicated,
    [],
    'these channels are registered more than once, and Electron throws on the second registration at startup:\n  ' +
      duplicated.join('\n  '),
  )
})
