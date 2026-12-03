import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  SELECTION_EVENT_CHANNEL,
  SELECTION_MESSAGE_SOURCE,
  SELECTION_PLACE_CHANNEL,
  installSelectionRelay,
  placeOf,
  selectionMessageOf,
  type MessageEventLike,
  type SelectionEnv,
} from '../src/preload/page-selection.js';

const rect = { x: 10, y: 20, width: 100, height: 16 };

/** A stand-in for the two Electron objects and the window. Records everything, so silence is observable. */
const harness = (): {
  readonly env: SelectionEnv;
  readonly sent: Array<{ channel: string; payload: unknown }>;
  readonly posted: unknown[];
  readonly placeListeners: Array<(event: unknown, payload: unknown) => void>;
  readonly messageListeners: Array<(event: MessageEventLike) => void>;
  emitMessage: (data: unknown, source?: unknown) => void;
  emitPlace: (payload: unknown) => void;
} => {
  const sent: Array<{ channel: string; payload: unknown }> = [];
  const posted: unknown[] = [];
  const placeListeners: Array<(event: unknown, payload: unknown) => void> = [];
  const messageListeners: Array<(event: MessageEventLike) => void> = [];
  const windowLike = {
    addEventListener: (_type: 'message', listener: (event: MessageEventLike) => void): void => {
      messageListeners.push(listener);
    },
    postMessage: (message: unknown): void => {
      posted.push(message);
    },
  };
  const env: SelectionEnv = {
    ipc: {
      send: (channel, payload) => sent.push({ channel, payload }),
      on: (channel, listener) => {
        if (channel === SELECTION_PLACE_CHANNEL) placeListeners.push(listener);
      },
    },
    window: windowLike,
  };
  return {
    env,
    sent,
    posted,
    placeListeners,
    messageListeners,
    emitMessage: (data, source = windowLike) => {
      for (const listener of messageListeners) listener({ data, source });
    },
    emitPlace: (payload) => {
      for (const listener of placeListeners) listener({}, payload);
    },
  };
};

test('a selection from our page script is forwarded, with the rectangle main needs', () => {
  const h = harness();
  installSelectionRelay(h.env);
  h.emitMessage({ source: SELECTION_MESSAGE_SOURCE, kind: 'select', text: 'hello', rect });
  assert.equal(h.sent.length, 1);
  assert.equal(h.sent[0]?.channel, SELECTION_EVENT_CHANNEL);
  assert.deepEqual(h.sent[0]?.payload, { kind: 'select', text: 'hello', rect });
});

test('an idle page sends nothing at all', () => {
  // The brief's hard requirement: open a tab, do nothing, and the relay must be silent. Here "nothing" is a
  // stream of unrelated messages - which is what a real page produces constantly.
  const h = harness();
  installSelectionRelay(h.env);
  for (const noise of [{ hello: 'world' }, 'text', 42, null, undefined, { source: 'other' }]) h.emitMessage(noise);
  h.emitMessage({ source: SELECTION_MESSAGE_SOURCE, kind: 'select', text: 'x', rect }, h.env.window);
  h.emitMessage({ source: SELECTION_MESSAGE_SOURCE, kind: 'select', text: '   ', rect });
  assert.deepEqual(h.sent, []);
});

test('a message from a frame is ignored: only this window may drive the bar', () => {
  const h = harness();
  installSelectionRelay(h.env);
  h.emitMessage({ source: SELECTION_MESSAGE_SOURCE, kind: 'select', text: 'hello', rect }, { other: 'window' });
  assert.deepEqual(h.sent, []);
});

test('the page cannot skip the rule by posting a short or malformed selection itself', () => {
  assert.equal(selectionMessageOf({ source: SELECTION_MESSAGE_SOURCE, kind: 'select', text: 'a', rect }), null);
  assert.equal(selectionMessageOf({ source: SELECTION_MESSAGE_SOURCE, kind: 'select', text: 'ok', rect: { x: 1 } }), null);
  assert.equal(selectionMessageOf({ source: SELECTION_MESSAGE_SOURCE, kind: 'select', text: 'ok', rect: { x: 1, y: 2, width: 3, height: 4 } })?.kind, 'select');
  assert.equal(selectionMessageOf({ source: SELECTION_MESSAGE_SOURCE, kind: 'unexpected' }), null);
  assert.equal(selectionMessageOf({ source: 'not-ours', kind: 'clear' }), null);
});

test('clear is forwarded so a vanished selection can take the bar away', () => {
  const h = harness();
  installSelectionRelay(h.env);
  h.emitMessage({ source: SELECTION_MESSAGE_SOURCE, kind: 'clear' });
  assert.deepEqual(h.sent, [{ channel: SELECTION_EVENT_CHANNEL, payload: { kind: 'clear' } }]);
});

test('an action carries the id main needs and the text it was chosen for', () => {
  const h = harness();
  installSelectionRelay(h.env);
  h.emitMessage({ source: SELECTION_MESSAGE_SOURCE, kind: 'action', action: 'copy', text: 'hello' });
  assert.deepEqual(h.sent[0]?.payload, { kind: 'action', action: 'copy', text: 'hello' });
  assert.equal(selectionMessageOf({ source: SELECTION_MESSAGE_SOURCE, kind: 'action', action: '', text: 'hello' }), null);
});

test('a position from main goes back into the page world, and a broken one is dropped', () => {
  const h = harness();
  installSelectionRelay(h.env);
  h.emitPlace({ kind: 'place', x: 5, y: 6 });
  assert.deepEqual(h.posted, [{ source: SELECTION_MESSAGE_SOURCE, kind: 'place', x: 5, y: 6, actions: [] }]);

  assert.equal(placeOf({ kind: 'place', x: 1, y: Number.NaN }), null);
  assert.equal(placeOf({ kind: 'other', x: 1, y: 2 }), null);
  h.emitPlace({ kind: 'place', x: 'left', y: 2 });
  assert.equal(h.posted.length, 1);
});

test('the relay exposes nothing on window and writes nothing to a console', () => {
  // Both halves of the brief: "no exposure to window" and "silent when idle". Reading the source is the only
  // way to assert absence of something that would work perfectly if it were there.
  //
  // Comments are stripped first: the header explains that the file contains no `console.`, so a raw scan would
  // fail on the sentence that documents the rule (the same mistake this suite has made twice tonight).
  const source = readFileSync('src/preload/page-selection.ts', 'utf8');
  const code = source
    .split('\n')
    .filter((line) => {
      const trimmed = line.trimStart();
      return !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('/*');
    })
    .join('\n');
  for (const forbidden of ['console.', 'window.__', 'exposeInMainWorld', 'globalThis.__']) {
    assert.equal(code.includes(forbidden), false, `page-selection.ts must not contain ${forbidden}`);
  }
  const h = harness();
  installSelectionRelay(h.env);
  // Not a single call on the window object beyond adding our one listener.
  assert.equal(h.messageListeners.length, 1);
  assert.equal(h.placeListeners.length, 1);
});
