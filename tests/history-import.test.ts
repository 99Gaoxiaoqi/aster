/**
 * @kind regression
 *
 * The copy-read-delete flow for another browser's history: the copy is removed on every path, the source
 * is never opened in place, and the three failures stay three different answers.
 *
 * The privacy case is tested rather than merely documented: a locked file reports its error code and not
 * its path, because a Windows profile path contains the account name and this message is shown in the UI
 * and pasted into reports.
 *
 * Not covered: reading a real SQLite database. That step is injected and stays unimplemented until the
 * storage decision lands - which is exactly why the orchestration was written and tested first.
 */
import assert from 'node:assert/strict';
import { copyFileSync, existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { rankForAddressBar } from '../src/main/history-rank';

import {
  describeHistoryResult,
  importHistory,
  importHistoryToTemp,
  nodeSqliteDriver,
  toUnixMs,
  readHistoryRows,
  sqliteHistoryReader,
  toImportedRecords,
  encodeImportedRecords,
  mergeForHistoryList,
  type HistoryRow,
  type ImportIo
} from '../src/main/history-import';

const SOURCE = 'C:\\Users\\someone\\AppData\\Local\\Google\\Chrome\\User Data\\Default\\History';
const COPY = 'C:\\Temp\\aster-run-123\\History.copy';

const io = (overrides: Partial<ImportIo> = {}): ImportIo & { removed: string[]; copied: Array<[string, string]> } => {
  const removed: string[] = [];
  const copied: Array<[string, string]> = [];
  return {
    removed,
    copied,
    exists: () => true,
    copy: (from, to) => {
      copied.push([from, to]);
    },
    readRows: () => [{ url: 'https://example.com', title: 'Example', visitedAt: 1 }] satisfies HistoryRow[],
    remove: (path) => {
      removed.push(path);
    },
    ...overrides
  };
};

test('the source is copied, read, and the copy is deleted', () => {
  const fake = io();
  const result = importHistory(SOURCE, COPY, fake);
  assert.equal(result.status, 'ok');
  assert.equal(fake.copied.length, 1);
  // The source is never the file that gets read: only the copy is.
  assert.deepEqual(fake.copied[0], [SOURCE, COPY]);
  assert.deepEqual(fake.removed, [COPY]);
});

test('a locked source is reported by code, and the path never reaches the message', () => {
  const fake = io({
    copy: () => {
      const error = new Error(`EBUSY: resource busy or locked, open '${SOURCE}'`) as Error & { code: string };
      error.code = 'EBUSY';
      throw error;
    }
  });
  const result = importHistory(SOURCE, COPY, fake);
  assert.equal(result.status, 'source-locked');
  const sentence = describeHistoryResult(result);
  assert.doesNotMatch(sentence, /someone/, 'the account name must not appear in the message');
  assert.doesNotMatch(sentence, /AppData/i, 'the path must not appear in the message');
  assert.doesNotMatch(sentence, /EBUSY/, 'the raw error code is not a sentence for a person');
});

test('a missing source is its own answer, not a failure', () => {
  const result = importHistory(SOURCE, COPY, io({ exists: () => false }));
  assert.equal(result.status, 'source-missing');
  assert.match(describeHistoryResult(result), /没有找到/);
});

test('a full disk is a copy failure, not "the other browser is open"', () => {
  // Reporting every copy failure as a lock sends people to close a browser that is not the problem.
  const copyFails = importHistory(
    SOURCE,
    COPY,
    io({
      copy: () => {
        const error = new Error('ENOSPC') as Error & { code: string };
        error.code = 'ENOSPC';
        throw error;
      }
    })
  );
  assert.equal(copyFails.status, 'copy-failed');
  assert.equal(describeHistoryResult(copyFails), '复制历史记录失败，可能是磁盘空间不足或没有权限。');
});

test('a permission error is reported as a locked source, which is the advice that helps', () => {
  const locked = importHistory(
    SOURCE,
    COPY,
    io({
      copy: () => {
        const error = new Error('EPERM') as Error & { code: string };
        error.code = 'EPERM';
        throw error;
      }
    })
  );
  assert.equal(locked.status, 'source-locked');
  assert.equal(describeHistoryResult(locked), '这个浏览器正在使用历史记录文件，先关掉它再试。');
});

test('a read failure still deletes the copy', () => {
  // Leaving a copy of somebody's history in %TEMP% is worse than not importing: it is a privacy leak that
  // outlives the attempt.
  const fake = io({ readRows: () => {
    throw new Error('file is not a database')
  } });
  const result = importHistory(SOURCE, COPY, fake);
  assert.equal(result.status, 'read-failed');
  assert.equal(result.status === 'read-failed' ? result.copyDeleted : null, true);
  assert.deepEqual(fake.removed, [COPY]);
});

test('a failed delete is reported instead of being assumed to have worked', () => {
  const fake = io({
    remove: () => {
      throw new Error('EPERM')
    }
  });
  const result = importHistory(SOURCE, COPY, fake);
  assert.equal(result.status, 'ok');
  assert.equal(result.status === 'ok' ? result.copyDeleted : null, false);
});

test('every outcome has its own sentence', () => {
  const sentences = [
    describeHistoryResult({ status: 'ok', rows: [], copyDeleted: true }),
    describeHistoryResult({ status: 'source-missing' }),
    describeHistoryResult({ status: 'source-locked', code: 'EBUSY' }),
    describeHistoryResult({ status: 'copy-failed', code: 'ENOSPC' }),
    describeHistoryResult({ status: 'read-failed', detail: 'x', copyDeleted: true })
  ];
  assert.equal(new Set(sentences).size, sentences.length);
});

/** A real SQLite file shaped like Chrome's `urls` table, written with the driver the main process has. */
const writeHistoryDatabase = async (path: string): Promise<void> => {
  const sqlite = (await import('node:sqlite')) as unknown as {
    DatabaseSync: new (path: string) => {
      exec: (sql: string) => void
      prepare: (sql: string) => { run: (...values: unknown[]) => void }
      close: () => void
    }
  };
  const db = new sqlite.DatabaseSync(path);
  try {
    db.exec('CREATE TABLE urls (id INTEGER PRIMARY KEY, url TEXT, title TEXT, last_visit_time INTEGER)');
    const insert = db.prepare('INSERT INTO urls (url, title, last_visit_time) VALUES (?, ?, ?)');
    insert.run('https://example.com/a', 'Example', 13_300_000_000_000_000);
    // A BigInt literal, so SQLite stores the exact odd number. The number literal 13_300_000_000_000_001 rounds
    // to the even value above at parse time, which would make any "the two agree" assertion true for the wrong
    // reason: they would be the same value before the driver ever saw them.
    insert.run('https://example.com/b', '', 13_300_000_000_000_001n);
    // Ten seconds after /a, so the conversion has a difference whose millisecond value is checkable.
    insert.run('https://example.com/c', 'Later', 13_300_000_010_000_000n);
    // Rows the reader must drop rather than pass on: an internal page and a null url.
    insert.run('chrome://settings', 'Settings', 1);
  } finally {
    db.close();
  }
};

test('a real Chrome-shaped sqlite file is read through the copy, and the copy is then deleted', async (context) => {
  let directory: string | null = null;
  try {
    directory = mkdtempSync(join(tmpdir(), 'aster-history-test-'));
    const source = join(directory, 'History');
    const copy = join(directory, 'History.copy');
    await writeHistoryDatabase(source);

    const driver = nodeSqliteDriver(await import('node:sqlite'));
    const result = importHistory(source, copy, {
      exists: existsSync,
      copy: copyFileSync,
      readRows: sqliteHistoryReader(driver),
      remove: (path) => rmSync(path, { force: false })
    });

    assert.equal(
      result.status,
      'ok',
      // Carrying the read error into the assertion message: "read-failed" alone does not say why.
      result.status === 'read-failed' ? result.detail : ''
    );
    if (result.status !== 'ok') return;
    assert.deepEqual(
      result.rows.map((row) => row.url),
      ['https://example.com/a', 'https://example.com/b', 'https://example.com/c']
    );
    // The title column survives empty, rather than becoming the string "undefined".
    assert.equal(result.rows[1]?.title, '');
    // Chrome's 13300000000000000 microseconds is 2022-06-18T04:26:40.000Z, and must arrive as Unix ms.
    assert.equal(new Date(result.rows[0]?.visitedAt ?? 0).toISOString(), '2022-06-18T04:26:40.000Z');
    // A quantity check, not an equality of identical values: /c is ten seconds after /a, so the conversion has
    // to show exactly 10000 ms. This is what proves the microsecond-to-millisecond division happens at all.
    assert.equal((result.rows[2]?.visitedAt ?? 0) - (result.rows[0]?.visitedAt ?? 0), 10_000);
    // /b is one microsecond after /a, below the millisecond the row carries: it must not shift the time.
    assert.equal(result.rows[1]?.visitedAt, result.rows[0]?.visitedAt);
    assert.equal(result.copyDeleted, true);
    // The copy is gone and the source is untouched.
    assert.equal(existsSync(copy), false);
    assert.equal(existsSync(source), true);
  } finally {
    if (directory !== null) rmSync(directory, { recursive: true, force: true });
  }
});

test('a file that is not a database is a read failure, not a crash, and the copy still goes', async () => {
  let directory: string | null = null;
  try {
    directory = mkdtempSync(join(tmpdir(), 'aster-history-test-'));
    const source = join(directory, 'History');
    const copy = join(directory, 'History.copy');
    writeFileSync(source, 'this is not sqlite');

    const driver = nodeSqliteDriver(await import('node:sqlite'));
    const result = importHistory(source, copy, {
      exists: existsSync,
      copy: copyFileSync,
      readRows: sqliteHistoryReader(driver),
      remove: (path) => rmSync(path, { force: false })
    });

    assert.equal(result.status, 'read-failed');
    assert.equal(existsSync(copy), false);
  } finally {
    if (directory !== null) rmSync(directory, { recursive: true, force: true });
  }
});

test('rows without an http url are dropped, including null and internal pages', () => {  const rows = readHistoryRows({
    prepare: () => ({
      all: () => [
        { url: 'https://ok.example.com', title: 'ok', visitTime: 5 },
        { url: 'chrome-extension://abc/page', title: 'extension', visitTime: 6 },
        { url: null, title: 'gone', visitTime: 7 },
        'not an object'
      ]
    }),
    close: () => undefined
  });
  assert.deepEqual(
    rows.map((row) => row.url),
    ['https://ok.example.com']
  );
});

test('a Chrome timestamp is converted at the boundary, exactly, from BigInt', () => {
  // 13300000000000000 microseconds since 1601 is past 2^53; the BigInt path is exact and this is the value
  // measured in a real Electron/Node 24 process.
  assert.equal(toUnixMs(13_300_000_000_000_000n), Date.parse('2022-06-18T04:26:40.000Z'));
  // The CAST(... AS TEXT) fallback yields the same digits as a string and must agree with it.
  assert.equal(toUnixMs('13300000000000000'), Date.parse('2022-06-18T04:26:40.000Z'));
  // Garbage is "unknown", not 1601 and not NaN.
  assert.equal(toUnixMs('not a number'), 0);
  assert.equal(toUnixMs(undefined), 0);
});

test('the private directory is removed on success, on a locked source, and on a read failure', () => {
  // The invariant is the sequence, not the syscalls: whatever happens, no copy of somebody's history survives
  // the call - including the -wal and -shm files a SQLite connection may leave beside it.
  const removed: string[] = [];
  const base = {
    makeTempDir: () => 'C:\\Temp\\aster-run-1',
    copyPath: (directory: string) => directory + '\\History.copy',
    removeDir: (directory: string) => {
      removed.push(directory);
    }
  };

  const ok = importHistoryToTemp(SOURCE, {
    ...base,
    copy: () => undefined,
    readRows: () => [{ url: 'https://example.com', title: '', visitedAt: 1 }]
  });
  assert.equal(ok.status, 'ok');

  const locked = importHistoryToTemp(SOURCE, {
    ...base,
    copy: () => {
      const error = new Error('EBUSY') as Error & { code: string };
      error.code = 'EBUSY';
      throw error;
    },
    readRows: () => []
  });
  assert.equal(locked.status, 'source-locked');

  const failedRead = importHistoryToTemp(SOURCE, {
    ...base,
    copy: () => undefined,
    readRows: () => {
      throw new Error('file is not a database');
    }
  });
  assert.equal(failedRead.status, 'read-failed');

  assert.deepEqual(removed, ['C:\\Temp\\aster-run-1', 'C:\\Temp\\aster-run-1', 'C:\\Temp\\aster-run-1']);
});

test('a directory that cannot be created is a copy failure, not a crash', () => {
  const removed: string[] = [];
  const result = importHistoryToTemp(SOURCE, {
    makeTempDir: () => {
      const error = new Error('ENOSPC') as Error & { code: string };
      error.code = 'ENOSPC';
      throw error;
    },
    copyPath: (directory) => directory,
    copy: () => undefined,
    readRows: () => [],
    removeDir: (directory) => {
      removed.push(directory);
    }
  });
  assert.equal(result.status, 'copy-failed');
  // Nothing was created, so nothing is deleted - and crucially the fake was never asked to clean up a path it
  // never handed out.
  assert.deepEqual(removed, []);
});

test('merging sorts by time, not by file order, and keeps the newer copy of a url', () => {
  // The store's list() walks its file backwards, so position stands in for time. An import backfills older
  // visits and breaks that, so this merge never uses position.
  const own = [{ url: 'https://own.example/', title: 'own', visitedAt: 1_000 }];
  const imported = [
    { url: 'https://old.example/', title: 'old', visitedAt: 500 },
    { url: 'https://own.example/', title: 'own older copy', visitedAt: 900 }
  ];
  const merged = mergeForHistoryList(own, imported).entries;

  assert.deepEqual(
    merged.map((record) => record.url),
    ['https://own.example/', 'https://old.example/']
  );
  // The deduplicated row is the newer one, not the one that came first in the array.
  assert.equal(merged[0]?.title, 'own');
  assert.equal(merged[0]?.visitedAt, 1_000);
});

test('imported visits keep their original time, and are written as one JSONL string', () => {
  // append() would replace visitedAt with "now": the address bar ranks by it, so yesterday's page would sort
  // behind every imported one, and the store's head-trimming would evict the user's oldest real visits.
  const records = toImportedRecords([
    { url: 'https://a.example/', title: 'A', visitedAt: 1_658_000_000_000 },
    { url: 'https://b.example/', title: 'B', visitedAt: 1_657_000_000_000 }
  ]);
  assert.deepEqual(records[0], { url: 'https://a.example/', title: 'A', visitedAt: 1_658_000_000_000 });

  const text = encodeImportedRecords(records);
  // One write, one line per record: 3000 rows cost one append instead of 3000 full-file rewrites (2.5s measured).
  assert.equal(text.split('\n').filter((line) => line !== '').length, 2);
  assert.equal(text.endsWith('\n'), true);
  // The round trip has to preserve the timestamp to the millisecond, or the whole point of a separate file is lost.
  const readBack = text
    .split('\n')
    .filter((line) => line !== '')
    .map((line) => JSON.parse(line) as { visitedAt: number });
  assert.deepEqual(
    readBack.map((record) => record.visitedAt),
    [1_658_000_000_000, 1_657_000_000_000]
  );
});

test('counter-example: handing the display merge to the address-bar rank collapses every count to 1', () => {
  // This asserts the hazard, not a wish. The wrapper makes the mistake a compile error; this keeps it loud if
  // someone unwraps `.entries` (or casts) and feeds it to the ranker anyway. If the ranker ever stops collapsing
  // duplicates, this goes red and the decision gets looked at again - which is the point.
  const now = 1_700_000_000_000;
  const own = Array.from({ length: 5 }, () => ({ url: 'https://shop.example/docs', title: 'docs', visitedAt: now }));
  const merged = mergeForHistoryList(own, [], 50);
  assert.equal(merged.entries.length, 1, 'the display merge keeps one row per url');
  const ranked = rankForAddressBar(merged.entries, 'docs');
  assert.equal(ranked[0]?.visitCount, 1, 'frequency is gone: the ranker saw one visit per url');
  // The raw array keeps the five visits, which is what the ranker needs.
  assert.equal(rankForAddressBar(own, 'docs')[0]?.visitCount, 5);
});

test('the display wrapper is a compile error at the ranker, and this test fails if that ever stops being true', () => {
  // A runtime assertion cannot see a type-level guarantee, so this one is enforced by tsc: if the wrapper ever
  // becomes an array of VisitLike again, the `@ts-expect-error` below is unused and typecheck fails. The function
  // is never called - calling it would throw at runtime, which is the wrong reason for a red.
  const misuse = () => {
    // @ts-expect-error the wrapper is an object, not a visit array: passing it to the ranker must not compile
    return rankForAddressBar(mergeForHistoryList([], []), 'x');
  };
  assert.equal(typeof misuse, 'function');
});

test('the wrapper is not an array, which is the premise the compile-time guard rests on', () => {
  // The guard is that the wrapper is not a `ReadonlyArray`, so the ranker cannot take it. What would defeat it is
  // widening the ranker's parameter (to Iterable / unknown[] / any) - and that is what the @ts-expect-error above
  // watches, since an `any` parameter would make that directive unused. Adding [Symbol.iterator] here would *not*
  // defeat it: measured, a merely iterable wrapper still fails against ReadonlyArray.
  const merged = mergeForHistoryList([], []);
  assert.equal(Array.isArray(merged), false);
  assert.equal(Array.isArray(merged.entries), true);
});
