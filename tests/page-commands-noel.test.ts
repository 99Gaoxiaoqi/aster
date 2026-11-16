import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  type CommandableContents,
  type PageCommand,
  refusalFor,
  runPageCommand,
  viewSourceUrl,
} from '../src/main/page-commands.js';

/**
 * A stand-in for the page. Every method records the call, because the thing under test is the
 * decision to call it - not whether Electron works.
 */
const fakeContents = (overrides: Partial<CommandableContents> & { url?: string } = {}) => {
  const calls: string[] = [];
  let url = overrides.url ?? 'https://example.com/page';
  let devtools = false;

  const contents: CommandableContents = {
    isDestroyed: () => false,
    print: () => calls.push('print'),
    openDevTools: () => {
      devtools = true;
      calls.push('openDevTools');
    },
    isDevToolsOpened: () => devtools,
    closeDevTools: () => {
      devtools = false;
      calls.push('closeDevTools');
    },
    getURL: () => url,
    loadURL: async (next: string) => {
      calls.push(`loadURL ${next}`);
      url = next;
    },
    ...overrides,
  };

  return { contents, calls, setUrl: (next: string) => (url = next) };
};

test('view-source is a prefix that is not applied twice', () => {
  assert.equal(viewSourceUrl('https://example.com'), 'view-source:https://example.com');
  assert.equal(
    viewSourceUrl('view-source:https://example.com'),
    'view-source:https://example.com',
    'pressing view-source twice must not show a page whose text is "view-source:"',
  );
});

test('each refusal names a different reason, so a blank page is not reported as a broken command', () => {
  const { contents } = fakeContents();
  assert.equal(refusalFor('print', contents), null);

  const destroyed = fakeContents({ isDestroyed: () => true }).contents;
  assert.match(String(refusalFor('print', destroyed)), /already been closed/);

  const blank = fakeContents({ url: '' }).contents;
  assert.match(String(refusalFor('print', blank)), /no address yet/);

  const source = fakeContents({ url: 'view-source:https://example.com' }).contents;
  assert.match(String(refusalFor('print', source)), /not printable/);
  assert.equal(refusalFor('viewSource', source), null, 'viewing an already-viewed source is still allowed');
});

test('print asks for backgrounds, because a page that looks printed usually relies on them', () => {
  const { contents, calls } = fakeContents();
  const options: { printBackground?: boolean }[] = [];
  const printing = fakeContents({
    print: (opts?: { printBackground?: boolean }) => {
      options.push(opts ?? {});
      calls.push('print');
    },
  });

  runPageCommand('print', contents);
  assert.deepEqual(calls, ['print']);

  runPageCommand('print', printing.contents);
  assert.equal(options[0].printBackground, true);
});

test('devtools is a toggle: the second press closes what the first press opened', () => {
  const { contents, calls } = fakeContents();
  assert.deepEqual(runPageCommand('devTools', contents), { ran: true, detail: 'devtools were opened' });
  assert.deepEqual(runPageCommand('devTools', contents), { ran: true, detail: 'devtools were closed' });
  assert.deepEqual(calls, ['openDevTools', 'closeDevTools']);
  assert.equal(contents.isDevToolsOpened(), false);
});

test('view source replaces the page with its own source and reports that it did', () => {
  const { contents, calls, setUrl } = fakeContents();
  const result = runPageCommand('viewSource', contents);
  assert.equal(result.ran, true);
  assert.deepEqual(calls, ['loadURL view-source:https://example.com/page']);
  setUrl('https://example.com/other');
  assert.equal(contents.getURL(), 'https://example.com/other');
});

test('a refused command runs nothing at all', () => {
  for (const command of ['print', 'viewSource', 'devTools'] as PageCommand[]) {
    const { contents, calls } = fakeContents({ isDestroyed: () => true });
    const result = runPageCommand(command, contents);
    assert.equal(result.ran, false, `${command} must not claim to have run on a closed page`);
    assert.deepEqual(calls, [], `${command} must not touch a closed page`);
  }
});
