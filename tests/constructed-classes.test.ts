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
  // The CLASS is what has no constructor; the MODULE is very much in use - scrubUrl (browser-manager),
  // normalizeEntry and MAX_ENTRIES (index.ts) are imported from it in production. Saying "this file is dead
  // weight" would read as permission to delete the file, and that deletion takes three live call sites with it.
  ActivityLog:
    'this class, not this file: activity moved to SQLite (src/main/activity-store.ts) so nothing constructs the jsonl log any more, while the module still supplies scrubUrl, normalizeEntry and MAX_ENTRIES to three production call sites. Deleting the class is a separate reviewable change; deleting the file is not',
    Scheduler:
      'the deciding is finished and tested - a missed run is skipped and counted instead of replayed, a witnessed occurrence runs, and a task added to a running scheduler does not inherit a backlog. Nothing constructs one yet because the interval that calls tick belongs to the main process. The wiring point is src/main/index.ts building one Scheduler from the stored tasks and calling tick on an interval; a ticker inside this module would need a fake clock to test, which is exactly what driving it from outside avoids',
  AsterPiEventMapper:
    'Lane A additive foundation: the pi AgentSessionEvent to Aster row translator is constructed by its tests only. The wiring point is src/agent/index.ts in Lane B, which builds one mapper for the live pi session and subscribes the session events to it; that cutover removes this record',
  ChatSessionStore:
    'Lane B1 additive storage: the pi JSONL chat-session store is constructed by its tests only while the old ChatStore still serves the loop. The wiring point is src/agent/index.ts in the Lane B cutover, which replaces the old store with this one and removes this record'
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

/**
 * `new X(` anywhere in src, including the defining file: a class that builds itself is still an instance.
 * A dependency-injected constructor (`new deps.X(`) counts too - it is still the line that makes the object.
 */
const constructionCount = (files: string[], name: string): number => {
  const pattern = new RegExp('new (?:[A-Za-z_$][\\w$]*\\.)*' + name + '\\s*[(<]', 'g');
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
