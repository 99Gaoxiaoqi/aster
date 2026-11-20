import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/**
 * The contract-side gate: the channels named in `src/shared/ipc.ts` must exist on both sides of
 * the wire, and the contract must not drift from what main actually registers.
 *
 * Division of labour with `tests/ipc-wiring.test.ts`, which already checks the two ends of the
 * whole surface against each other (preload calls ↔ main handlers, bidirectionally, across all of
 * src/main). Two gates checking the same set is how one of them goes stale; this file therefore
 * keeps only the three directions only a contract can answer:
 *
 *   contract → main     every registered channel has a handler            (a name nobody answers)
 *   contract → preload  every registered channel is exposed               (a call the renderer cannot make)
 *   main → contract     a channel migrated onto the contract is IN it     (the quiet bypass, where
 *                                                                         a new channel skips the
 *                                                                         contract and nothing goes red)
 *
 * The gate starts half-open on purpose: `MIGRATED_CHANNELS` lists the channels moved onto the
 * contract so far (pins and zoom - pins is the one whose absence killed the Pins component on
 * every mount). Tightening happens batch by batch; a gate that demanded all 106 channels on day
 * one would be red for a month and believed by nobody.
 *
 * The source is read as text, like every gate in this suite. The channel names are extracted from
 * the whole contract file, not from the `as const` arrays: those arrays hold references
 * (`[PIN_LIST, ...]`), so the first draft's block-extractor found nothing and the positivity guard
 * caught it - the gate went red on itself before it could pass for nothing.
 */
const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const CONTRACT_SOURCE = path.join(REPO_ROOT, 'src', 'shared', 'ipc.ts');
const MAIN_INDEX = path.join(REPO_ROOT, 'src', 'main', 'index.ts');
const PRELOAD_SOURCE = path.join(REPO_ROOT, 'src', 'preload', 'index.ts');

/** Channels migrated onto the contract. Append as batches move them; the gate grows with the list. */
const MIGRATED_CHANNELS = [
  'aster:pins:list',
  'aster:pins:add',
  'aster:pins:remove',
  'aster:zoom:step',
  'aster:zoom:reset',
  'aster:suggest:query',
  'aster:cpu:watch'
];

const readSource = (file: string): string => {
  assert.ok(REPO_ROOT, 'ASTER_REPO_ROOT is not set - run the suite through `npm test`');
  assert.ok(existsSync(file), `source not found at ${file}`);
  return readFileSync(file, 'utf8');
};

/** Every `channel: '...'` value in the contract file. The file IS the contract, so the whole text is the source. */
const contractChannels = (source: string): string[] => [...source.matchAll(/channel: '([^']+)'/g)].map((m) => m[1]);

/** Every `ipcMain.handle('...')` registration in a main-process source file. */
const registeredHandlers = (source: string): string[] =>
  [...source.matchAll(/ipcMain\.handle\(\s*'([^']+)'/g)].map((m) => m[1]);

/** Every `ipcRenderer.invoke('...')` exposure in the preload. */
const exposedInvokes = (source: string): string[] =>
  [...source.matchAll(/ipcRenderer\.invoke\(\s*'([^']+)'/g)].map((m) => m[1]);

test('every invoke channel in the contract has a handler in main', () => {
  const contract = contractChannels(readSource(CONTRACT_SOURCE));
  assert.ok(contract.length > 0, 'no channel names found in the contract; if the extraction broke, the gate would pass for nothing');
  const handlers = registeredHandlers(readSource(MAIN_INDEX));
  const missing = contract.filter((name) => !handlers.includes(name));
  assert.deepEqual(
    missing,
    [],
    'contract channels with no ipcMain.handle - the renderer would await forever:\n  ' + missing.join('\n  ')
  );
});

test('every invoke channel in the contract is exposed by the preload', () => {
  const contract = contractChannels(readSource(CONTRACT_SOURCE));
  const exposed = exposedInvokes(readSource(PRELOAD_SOURCE));
  const missing = contract.filter((name) => !exposed.includes(name));
  assert.deepEqual(
    missing,
    [],
    'contract channels the preload never exposes - the renderer cannot call them:\n  ' + missing.join('\n  ')
  );
});

test('every migrated handler name is in the contract', () => {
  const contract = contractChannels(readSource(CONTRACT_SOURCE));
  const handlers = registeredHandlers(readSource(MAIN_INDEX));
  // Only channels that actually exist in main are checked: a migrated name whose handler has not
  // landed yet is the first gate's finding, not a bypass, and duplicating it here would report the
  // same wrongness twice under two names.
  const onDisk = MIGRATED_CHANNELS.filter((name) => handlers.includes(name));
  assert.ok(onDisk.length > 0, 'none of the migrated channels exists in main yet; if the migration was reverted, prune MIGRATED_CHANNELS');
  const offContract = onDisk.filter((name) => !contract.includes(name));
  assert.deepEqual(
    offContract,
    [],
    'handlers migrated onto the contract but missing from it - the gate is being bypassed:\n  ' + offContract.join('\n  ')
  );
});
