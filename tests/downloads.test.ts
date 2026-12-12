/**
 * @kind detection
 *
 * Downloads, one layer below the window.
 *
 * The parts that can be wrong here are all arithmetic and rules: what a state string means, what a
 * percentage is when the server never said how big the file is, and which rows are allowed to exist.
 * None of that needs Electron, and all of it is what makes the page trustworthy - a list that shows
 * "NaN%" or a row with no filename is worse than no list.
 *
 * What this cannot see: whether `will-download` fires, whether the file lands where Electron says it
 * did, and whether `showItemInFolder` opens anything. Those need a real download, and the handoff
 * records that they have not been observed.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import {
  DOWNLOAD_STATES,
  DownloadStore,
  MAX_DOWNLOADS,
  formatBytes,
  formatWhen,
  percentOf,
  safeDownloadName,
  safeSavePath,
  sanitizeDownloads,
  stateFor,
  type DownloadRecord
} from '../src/main/download-store.js'
import { DOWNLOADS_CSS, renderDownloadsPage } from '../src/main/downloads-page.js'

const row = (over: Partial<DownloadRecord> = {}): DownloadRecord => ({
  id: 'a',
  filename: 'file.zip',
  url: 'https://example.com/file.zip',
  receivedBytes: 0,
  totalBytes: 0,
  state: 'running',
  path: '',
  startedAt: 1_700_000_000_000,
  ...over
})

const escape = (value: string): string =>
  value.replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char] ?? char)

test('every state Electron reports maps to one the listener can store', () => {
  assert.equal(stateFor('progressing'), 'running')
  assert.equal(stateFor('completed'), 'done')
  // Electron's `cancelled` covers two different facts, and this function only sees the event, not who
  // caused it: the listener splits it afterwards. Anything nobody asked for keeps `failed`.
  assert.equal(stateFor('cancelled'), 'failed')
  assert.equal(stateFor('interrupted'), 'interrupted')
  // A state this build has never heard of must not become a row nothing knows how to draw.
  assert.equal(stateFor('something-new'), 'running')
})

test('a percentage is null, not NaN, when the server never said how big the file is', () => {
  assert.equal(percentOf(row({ receivedBytes: 10, totalBytes: 0 })), null)
  assert.equal(percentOf(row({ receivedBytes: 50, totalBytes: 200 })), 25)
  // Chunked responses can report more received than total; the page must not print 105%.
  assert.equal(percentOf(row({ receivedBytes: 300, totalBytes: 200 })), 100)
  assert.equal(percentOf(row({ receivedBytes: -5, totalBytes: 200 })), 0)
})

test('byte sizes read the way a file manager writes them', () => {
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(999), '999 B')
  assert.equal(formatBytes(1024), '1 KB')
  assert.equal(formatBytes(1536), '1.5 KB')
  assert.equal(formatBytes(10 * 1024 * 1024), '10 MB')
  assert.equal(formatBytes(-1), '?')
  assert.equal(formatBytes(Number.NaN), '?')
})

test('a row that cannot be rendered is dropped rather than repaired', () => {
  const clean = sanitizeDownloads([
    row({ id: 'ok' }),
    row({ id: '' }),
    row({ filename: '' }),
    row({ url: '' }),
    row({ receivedBytes: Number.NaN }),
    row({ state: 'nonsense' as never }),
    null,
    'not a row'
  ])
  assert.deepEqual(clean.map((entry) => entry.id), ['ok'])
})

test('negative byte counts from a corrupt file are clamped, not shown', () => {
  const [clean] = sanitizeDownloads([row({ receivedBytes: -10, totalBytes: -1 })])
  assert.equal(clean.receivedBytes, 0)
  assert.equal(clean.totalBytes, 0)
})

test('the list is bounded, newest first, and updating keeps the row in place', () => {
  const store = new DownloadStore()
  for (let i = 0; i < MAX_DOWNLOADS + 5; i++) store.upsert(row({ id: 'id-' + i }))

  const list = store.list()
  assert.equal(list.length, MAX_DOWNLOADS)
  assert.equal(list[0].id, 'id-' + (MAX_DOWNLOADS + 4), 'the newest download is first')

  const updated = store.update(list[0].id, { receivedBytes: 42, state: 'done' })
  assert.equal(updated?.receivedBytes, 42)
  assert.equal(store.list()[0].id, list[0].id, 'an update must not reorder the list')

  assert.equal(store.update('missing', { state: 'done' }), undefined)
})

test('a copy is handed out, so a caller cannot change the list behind the store', () => {
  const store = new DownloadStore()
  store.upsert(row())
  const list = store.list() as Array<{ filename: string }>
  list[0].filename = 'changed'
  assert.equal(store.list()[0].filename, 'file.zip')
})

test('an undo puts cleared rows behind anything that arrived since', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aster-downloads-undo-'))
  try {
    const store = new DownloadStore(path.join(dir, 'downloads.json'))
    store.upsert(row({ id: 'old', startedAt: 1 }))
    store.upsert(row({ id: 'old2', startedAt: 2 }))
    const cleared = store.list()
    store.clear()
    store.upsert(row({ id: 'new', startedAt: 3 }))
    assert.equal(store.restore(cleared), 2)
    // Newer rows stay in front; the restored snapshot keeps its old order behind them.
    assert.deepEqual(store.list().map((entry) => entry.id), ['new', 'old2', 'old'])
    assert.equal(new DownloadStore(path.join(dir, 'downloads.json')).list().length, 3, 'the restore was not written')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('an undo never rolls a same-id download back to its cleared progress', () => {
  const store = new DownloadStore()
  store.upsert(row({ id: 'x', receivedBytes: 10, state: 'running', startedAt: 1 }))
  store.upsert(row({ id: 'y', receivedBytes: 20, state: 'running', startedAt: 2 }))
  const cleared = store.list()
  store.clear()
  const current = store.upsert(row({ id: 'x', receivedBytes: 99, state: 'running', startedAt: 1 }))
  assert.equal(store.restore(cleared), 2)
  const rows = store.list()
  assert.equal(rows[0]?.id, 'x', 'the newer row must stay first')
  assert.equal(rows[0]?.receivedBytes, current.receivedBytes, 'the old snapshot overwrote newer progress')
  assert.deepEqual(rows.map((entry) => entry.id), ['x', 'y'])
})

test('a failed restore write keeps the list unchanged and reports zero', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aster-downloads-undo-fail-'))
  try {
    let fail = false
    const store = new DownloadStore(path.join(dir, 'downloads.json'), () => {
      if (fail) throw new Error('disk full')
    })
    store.upsert(row({ id: 'a', startedAt: 1 }))
    const cleared = store.list()
    store.clear()
    fail = true
    assert.equal(store.restore(cleared), 0)
    assert.deepEqual(store.list(), [], 'a failed restore must not change memory')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the page prints the filename escaped and never the raw url', () => {
  const html = renderDownloadsPage({
    downloads: [row({ filename: '<img onerror=alert(1)>.zip', path: 'C:\\x\\<img>.zip', state: 'done', totalBytes: 2048 })],
    notice: '',
    escape,
    style: DOWNLOADS_CSS
  })

  assert.ok(html.includes('&lt;img onerror=alert(1)&gt;.zip'), 'the filename must be escaped')
  assert.ok(!html.includes('<img onerror'), 'no raw tag from a server-supplied filename')
  assert.ok(html.includes('2 KB'), 'a finished download shows its size')
  assert.ok(html.includes('打开所在文件夹'), 'a finished download offers its folder')
})

test('an empty list says so instead of rendering an empty box', () => {
  const html = renderDownloadsPage({ downloads: [], notice: '', escape, style: DOWNLOADS_CSS })
  assert.ok(html.includes('还没有下载'))
  assert.ok(!html.includes('清空列表'), 'nothing to clear, so no clear button')
})

test('clearing the download list is one press, with the undo left to the shell', () => {
  const rowItem = row({ state: 'done', path: 'C:\\x\\file.zip', totalBytes: 2048 })
  const html = renderDownloadsPage({ downloads: [rowItem], notice: '', escape, style: DOWNLOADS_CSS })
  assert.ok(html.includes('清空列表'))
  assert.ok(!html.includes('confirm=yes'), 'the page still asks for a second press')
})

test('the page css reads only variables the app defines', () => {
  // Every `var(--x)` here has to exist in the shared `:root` block, or the page renders unstyled -
  // which is exactly how the bookmarks page shipped broken earlier today.
  const used = new Set([...DOWNLOADS_CSS.matchAll(/var\((--[a-z-]+)/g)].map((match) => match[1]))
  const known = new Set([
    '--ink',
    '--ink-muted',
    '--ink-faint',
    '--border',
    '--separator',
    '--surface',
    '--surface-secondary',
    '--danger',
    '--danger-text',
    '--danger-surface',
    // The shared page block now carries the motion vocabulary too; the row hover uses these.
    '--motion-hover',
    '--motion-ease',
    // #46: the type scale. The page's font sizes are `calc(Npx * var(--font-scale))`, so this name has
    // to be in the shared block; it is declared there (`--font-scale: 1`) and replaced per render.
    '--font-scale'
  ])
  const unknown = [...used].filter((name) => !known.has(name))
  assert.deepEqual(unknown, [], 'these variables are not in the shared token block: ' + unknown.join(', '))
})

test('a server filename cannot choose its own directory', () => {
  assert.equal(safeDownloadName('../../etc/passwd'), 'passwd');
  assert.equal(safeDownloadName('..\\..\\Windows\\evil.exe'), 'evil.exe');
  assert.equal(safeDownloadName('C:\\Windows\\System32\\evil.exe'), 'evil.exe');
  assert.equal(safeDownloadName('/etc/passwd'), 'passwd');
  assert.equal(safeDownloadName('..'), 'download');
  assert.equal(safeDownloadName('.'), 'download');
  assert.equal(safeDownloadName(''), 'download');
  assert.equal(safeDownloadName('report.pdf'), 'report.pdf');
  // Windows refuses these names outright; a prefixed name is still recognisable and can be created.
  assert.equal(safeDownloadName('CON'), '_CON');
  assert.equal(safeDownloadName('con.txt'), '_con.txt');
  // Characters Windows refuses, control bytes, and the trailing dots/spaces it silently strips.
  assert.equal(safeDownloadName('a<b>c|d?.zip'), 'a_b_c_d_.zip');
  assert.equal(safeDownloadName('a\u0000b.txt'), 'ab.txt');
  assert.equal(safeDownloadName('name. . '), 'name');
});

test('every escaped name still resolves inside the download directory', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aster-download-path-'));
  try {
    for (const evil of ['../../evil.txt', '..\\..\\evil.txt', 'C:\\Windows\\evil.exe', '/etc/passwd', '....//evil']) {
      const saved = safeSavePath(dir, evil, () => false);
      assert.ok(
        path.resolve(saved).startsWith(path.resolve(dir) + path.sep),
        `${evil} escaped to ${saved}`,
      );
      assert.ok(!path.basename(saved).includes('..'), `${evil} kept a parent segment in ${saved}`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an existing file gets a numbered name instead of being overwritten', () => {
  const dir = path.resolve('/downloads');
  const taken = new Set([path.join(dir, 'report.pdf'), path.join(dir, 'report (1).pdf')]);
  assert.equal(safeSavePath(dir, 'report.pdf', (candidate) => taken.has(candidate)), path.join(dir, 'report (2).pdf'));

  const free = safeSavePath(dir, 'report.pdf', () => false);
  assert.equal(free, path.join(dir, 'report.pdf'));
});

test('the list survives a restart, and a running row comes back interrupted', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aster-downloads-store-'));
  const file = path.join(dir, 'downloads.json');
  try {
    const first = new DownloadStore(file);
    first.upsert(row({ id: 'done', filename: 'a.zip', state: 'done', path: path.join(dir, 'a.zip') }));
    first.upsert(row({ id: 'live', filename: 'b.zip', state: 'running' }));

    const second = new DownloadStore(file);
    assert.equal(second.list().length, 2, 'the list was not restored');
    assert.equal(second.get('done')?.path, path.join(dir, 'a.zip'));
    // The item lived in the session that is gone; claiming it is still running would be a row that
    // never finishes.
    assert.equal(second.get('live')?.state, 'interrupted');

    second.clear();
    assert.equal(new DownloadStore(file).list().length, 0, 'clearing the list was not persisted');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the page shows when a download started, and offers the actions its state allows', () => {
  const when = formatWhen(1_700_000_000_000);
  assert.match(when, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/);

  const done = renderDownloadsPage({
    downloads: [row({ id: 'a', filename: 'a.zip', state: 'done', path: 'C:\\Users\\me\\a.zip', startedAt: 1_700_000_000_000 })],
    notice: '',
    escape,
    style: DOWNLOADS_CSS
  });
  assert.ok(done.includes(when), 'the start time is missing from the row');
  assert.ok(done.includes('打开文件'), 'a finished download cannot be opened');
  assert.ok(done.includes('打开所在文件夹'));
  assert.ok(!done.includes('取消'), 'a finished download is offering to cancel itself');

  const running = renderDownloadsPage({
    downloads: [row({ id: 'b', filename: 'b.zip', state: 'running' })],
    notice: '',
    escape,
    style: DOWNLOADS_CSS
  });
  assert.ok(running.includes('取消'), 'a running download cannot be cancelled');
  assert.ok(!running.includes('打开文件'), 'a running download offers to open a file that is not there yet');
});

test('a row the person cancelled says so, and does not borrow the interrupted sentence', () => {
  // The two states differ in what the row invites: `interrupted` offers a retry, `cancelled` must not,
  // because the person is the one who stopped it. If the label mapping ever falls back, this is where
  // the wrong sentence shows up - a cancelled row reading "已中断" is the bug this test exists for.
  const html = renderDownloadsPage({
    downloads: [row({ id: 'c', filename: 'c.zip', state: 'cancelled', receivedBytes: 40, totalBytes: 100 })],
    notice: '',
    escape,
    style: DOWNLOADS_CSS
  })
  assert.ok(html.includes('已取消'), 'a cancelled download is not labelled')
  assert.ok(!html.includes('已中断'), 'a cancelled download is labelled as interrupted')
  assert.ok(!html.includes('40%'), 'a cancelled download still shows progress it will never reach')

  const english = renderDownloadsPage({
    downloads: [row({ id: 'c', filename: 'c.zip', state: 'cancelled' })],
    notice: '',
    escape,
    style: DOWNLOADS_CSS,
    lang: 'en'
  })
  assert.ok(english.includes('Cancelled'))
  assert.ok(!english.includes('Interrupted'))
})

test('the loader accepts a stored cancelled row, and still refuses a state it does not know', () => {
  const stored = (state: string): unknown => [
    { id: 'a', filename: 'a.zip', url: 'https://e.test/a', receivedBytes: 1, totalBytes: 2, state, path: '', startedAt: 1 }
  ]
  assert.equal(sanitizeDownloads(stored('cancelled')).length, 1, 'a saved cancelled row must survive a restart')
  assert.equal(sanitizeDownloads(stored('sideways')).length, 0)
  // Every state the type allows has to be in the loader's list, or a row silently disappears at load.
  assert.deepEqual([...DOWNLOAD_STATES].sort(), ['cancelled', 'done', 'failed', 'interrupted', 'running'])
})
