import assert from 'node:assert/strict';
import { test } from 'node:test';

import { type CommandableContents } from '../src/main/page-commands.js';
import {
  PAGE_COMMANDS,
  PAGE_COMMAND_CHANNEL,
  type PageCommandReply,
  registerPageCommands,
} from '../src/main/page-commands-ipc.js';

const fakeContents = (url = 'https://example.com/page') => {
  const calls: string[] = [];
  const contents: CommandableContents = {
    isDestroyed: () => false,
    print: () => calls.push('print'),
    openDevTools: () => calls.push('openDevTools'),
    isDevToolsOpened: () => calls.includes('openDevTools') && !calls.includes('closeDevTools'),
    closeDevTools: () => calls.push('closeDevTools'),
    getURL: () => url,
    loadURL: async (next: string) => {
      calls.push(`loadURL ${next}`);
    },
  };
  return { contents, calls };
};

const harness = (active: CommandableContents | null) => {
  let channel = '';
  let listener: ((event: unknown, command: unknown) => PageCommandReply) | null = null;
  registerPageCommands({
    handle: (name, fn) => {
      channel = name;
      listener = fn;
    },
    getActive: () => active,
  });
  assert.ok(listener, 'registerPageCommands must register exactly one listener');
  const send = (command: unknown) => (listener as (event: unknown, command: unknown) => PageCommandReply)(null, command);
  return { channel, send };
};

test('one channel carries all three commands, so a renamed channel stays one edit', () => {
  const { channel } = harness(fakeContents().contents);
  assert.equal(channel, PAGE_COMMAND_CHANNEL);
  assert.deepEqual([...PAGE_COMMANDS], ['print', 'viewSource', 'devTools']);
});

test('every command in the list is accepted by the listener it belongs to', () => {
  for (const command of PAGE_COMMANDS) {
    const { contents } = fakeContents();
    const { send } = harness(contents);
    const reply = send(command);
    assert.equal(reply.ok, true, `${command} should run when a page is in front`);
  }
});

test('an unknown command says so instead of acting as a no-op', () => {
  const { contents, calls } = fakeContents();
  const { send } = harness(contents);
  const reply = send('printf');
  assert.equal(reply.ok, false);
  assert.match(reply.detail, /unknown page command: printf/);
  assert.deepEqual(calls, []);
});

test('no page in front is a distinct refusal, not a crash and not a silent success', () => {
  const { send } = harness(null);
  const reply = send('print');
  assert.equal(reply.ok, false);
  assert.match(reply.detail, /no page in front/);
});

test('the listener returns the reason the page itself gave when it refuses', () => {
  const { contents } = fakeContents('');
  const { send } = harness(contents);
  const reply = send('print');
  assert.equal(reply.ok, false);
  assert.match(reply.detail, /no address yet/);
});
