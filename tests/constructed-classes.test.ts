/**
 * @kind detection
 *
 * A class that is exported, imported, tested - and never constructed.
 *
 * This is the gap `unwired-modules` cannot see. That gate asks "does somebody import this file", and the
 * answer for `activity-log.ts` is yes: `browser-manager` imports `scrubUrl` from it. But `scrubUrl` is a
 * function; the `ActivityLog` class next to it had never been instantiated anywhere, so `append()` could
 * not run no matter how green the suite was. Same for `ZoomStore`.
 *
 * The judgement is deliberately about **construction**, not import:
 *
 *   `import type` makes a module look wired.
 *   `import { oneFunction }` makes a module look wired.
 *   Neither puts an object in memory.
 *
 * A factory or a singleton is a legitimate reason to have no `new X(`, and the record exists for exactly
 * that: write the reason once, and the reverse assertion below deletes it the day one appears. False
 * positive costs one line; false negative costs a feature that does not exist while everything is green.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const SRC = path.join(REPO_ROOT, 'src');

const walk = (dir: string): string[] => {
  const out: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
};

/**
 * Classes that are not constructed on purpose, with the reason.
 *
 * A reason shorter than a sentence is not a reason: it cannot tell the next reader whether the class is
 * waiting on something or was forgotten.
 */
// Nothing in this record: `AdblockStore` was the last entry and index.ts constructs one now.
const NEVER_CONSTRUCTED: Record<string, string> = {
  // Its job moved to ActivityStore (src/main/activity-store.ts) when activity became SQLite; what still imports
  // this module are the shapes and the url scrubber, not the class. Recorded rather than deleted in the same
  // commit, so that deleting it is a decision somebody makes with the record in front of them.
  ActivityLog:
    'the jsonl log the app used before activity moved to SQLite; ActivityStore reads that file during migration instead, so nothing constructs this class. It stays because the file also holds the entry shapes, MAX_ENTRIES and scrubUrl, which are still imported - the class itself is dead weight and deleting it is a separate, reviewable change'
};

const MIN_REASON_WORDS = 12;

interface Declared {
  name: string;
  file: string;
}

const declaredClasses = (files: string[]): Declared[] => {
  const found: Declared[] = [];
  for (const file of files) {
    const source = readFileSync(file, 'utf8');
    for (const match of source.matchAll(/export class ([A-Za-z0-9_]+)/g)) {
      found.push({ name: match[1], file: path.relative(REPO_ROOT, file).replace(/\\/g, '/') });
    }
  }
  return found;
};

/** `new X(` anywhere in src, including the defining file: a class that builds itself is still an instance. */
const constructionCount = (files: string[], name: string): number => {
  const pattern = new RegExp('new ' + name + '\\s*[(<]', 'g');
  let total = 0;
  for (const file of files) total += (readFileSync(file, 'utf8').match(pattern) ?? []).length;
  return total;
};

test('every exported class is constructed somewhere, or says why it is not', () => {
  const files = walk(SRC);
  assert.ok(files.length >= 20, 'the scan read ' + files.length + ' files under src; if it read almost none this check proves nothing');

  const declared = declaredClasses(files);
  assert.ok(declared.length >= 5, 'the scan found ' + declared.length + ' exported classes; a regex that stopped matching would pass silently');

  const unconstructed = declared
    .filter((entry) => constructionCount(files, entry.name) === 0)
    .filter((entry) => NEVER_CONSTRUCTED[entry.name] === undefined)
    .map((entry) => entry.name + ' (' + entry.file + ')');

  assert.deepEqual(
    unconstructed,
    [],
    'these classes are exported and imported but nothing ever builds one, so their code cannot run:\n  ' +
      unconstructed.join('\n  ') +
      '\nRecord each in NEVER_CONSTRUCTED with what it waits on, or construct it.',
  );
});

test('a class recorded as never constructed has not been constructed since', () => {
  const files = walk(SRC);
  const stale = Object.keys(NEVER_CONSTRUCTED).filter((name) => constructionCount(files, name) > 0);

  assert.deepEqual(
    stale,
    [],
    'these classes now have a `new` in src, so the record is wrong and must be deleted:\n  ' + stale.join('\n  '),
  );
});

test('every recorded reason says what it is waiting on', () => {
  for (const [name, reason] of Object.entries(NEVER_CONSTRUCTED)) {
    const words = reason.trim().split(/\s+/).length;
    assert.ok(words >= MIN_REASON_WORDS, name + ' has a ' + words + '-word reason; a note that short cannot be acted on');
  }
});
