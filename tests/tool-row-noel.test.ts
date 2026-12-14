import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import type { AgentMessage } from '../src/shared/types.js';
import { MAX_DETAIL, compactJson, rowOf, screenshotUrl, toolLabel } from '../src/renderer/src/tool-row-model.js';
import {
  expandedFor,
  setExpandedFor,
  type StorageLike,
} from '../src/renderer/src/tool-row-state.js';

const call = (overrides: Partial<AgentMessage> = {}): AgentMessage => ({
  id: 'm1',
  role: 'tool',
  text: '',
  toolName: 'read_tab',
  startedAt: 1000,
  endedAt: 1250,
  status: 'done',
  ...overrides,
});

/** Drops a key rather than setting it to `undefined`: `exactOptionalPropertyTypes` refuses the latter. */
const withoutEnd = (message: AgentMessage): AgentMessage => {
  const { endedAt: _endedAt, ...rest } = message;
  return rest;
};

const fakeStorage = (): StorageLike & { readonly entries: Map<string, string> } => {
  const entries = new Map<string, string>();
  return {
    entries,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => {
      entries.set(key, value);
    },
  };
};

test('a failed call and a successful one differ in words, not only in colour', () => {
  const ok = rowOf(call({ status: 'done', result: { ok: true } }));
  const failed = rowOf(call({ status: 'error', text: 'The page was closed', result: undefined }));

  assert.equal(ok.statusLine, 'done');
  assert.equal(ok.statusLine.includes('failed'), false);
  assert.match(failed.statusLine, /^failed - The page was closed$/);
  assert.equal(failed.failureLine, 'The page was closed');
  assert.equal(ok.failureLine, null);
});

test('a failure with no message still says something: silence is the worst answer', () => {
  const failed = rowOf(call({ status: 'error', text: '   ' }));
  assert.equal(failed.failureLine, 'No reason was reported');
  assert.match(failed.statusLine, /No reason was reported/);
});

test('a finished call with no output says so instead of leaving the line blank', () => {
  const empty = rowOf(call({ status: 'done', text: '', result: null, args: undefined }));
  assert.equal(empty.statusLine, 'done - no output');
  assert.equal(empty.hasDetail, false);
  // A blank status would read as "still running", which is a different fact.
  assert.notEqual(empty.statusLine, '');
});

test('a running call is neither done nor failed', () => {
  const running = rowOf(withoutEnd(call({ status: 'running' })));
  assert.equal(running.status, 'running');
  assert.equal(running.statusLine, 'running');
  assert.equal(running.durationMs, null);
});

test('duration comes from the two stamps, and never from a guess', () => {
  assert.equal(rowOf(call()).durationMs, 250);
  assert.equal(rowOf(withoutEnd(call())).durationMs, null);
});

test('detail is only offered when there is something in it', () => {
  const withArgs = rowOf(call({ args: { tabId: 7 } }));
  assert.equal(withArgs.hasDetail, true);
  assert.match(withArgs.detail.args ?? '', /"tabId": 7/);
  assert.equal(rowOf(call({ args: {} })).detail.args, null, 'an empty object is not detail');
});

test('a screenshot is shown, not printed as json', () => {
  const shot = { dataUrl: 'data:image/png;base64,AAA' };
  assert.equal(screenshotUrl(shot), shot.dataUrl);
  assert.equal(screenshotUrl({ dataUrl: 'https://example.com/x.png' }), null);
  const row = rowOf(call({ result: shot }));
  assert.equal(row.detail.screenshot, shot.dataUrl);
  assert.equal(row.detail.result, null);
});

test('long detail is cut with an ellipsis, and a circular value does not throw', () => {
  const long = compactJson({ text: 'x'.repeat(MAX_DETAIL * 2) });
  assert.equal(long.length, MAX_DETAIL + 1);
  assert.equal(long.endsWith('…'), true);

  const circular: Record<string, unknown> = {};
  circular.self = circular;
  assert.equal(typeof compactJson(circular), 'string');
});

test('the tool label is prose for known tools and the raw name otherwise', () => {
  assert.equal(toolLabel('read_tab'), 'Reading page');
  assert.equal(toolLabel('some_new_tool'), 'some_new_tool');
});

test('the folded state round-trips through storage, keyed by message id', () => {
  const storage = fakeStorage();
  assert.equal(expandedFor(storage, 'm1'), false, 'closed until somebody opens it');
  setExpandedFor(storage, 'm1', true);
  assert.equal(expandedFor(storage, 'm1'), true);
  assert.equal(expandedFor(storage, 'm2'), false, 'one row opening must not open another');
  setExpandedFor(storage, 'm1', false);
  assert.equal(expandedFor(storage, 'm1'), false);
});

test('no storage, or a storage that throws, means collapsed rather than a broken transcript', () => {
  assert.equal(expandedFor(null, 'm1'), false);
  const angry: StorageLike = {
    getItem: () => {
      throw new Error('denied');
    },
    setItem: () => {
      throw new Error('denied');
    },
  };
  assert.equal(expandedFor(angry, 'm1'), false);
  assert.doesNotThrow(() => setExpandedFor(angry, 'm1', true));
  assert.equal(expandedFor(null, ''), false);
});

test('the row component keeps no fold state of its own', () => {
  // The brief: the folded state is part of the content. A second `useState` for `open` here would make the
  // state local again, and the `<details>` would forget it on the next render of the message list.
  const source = readFileSync('src/renderer/src/tool-row.tsx', 'utf8');
  assert.match(source, /open=\{expanded\}/, 'the details element must be controlled');
  const toolRow = source.slice(source.indexOf('export const ToolRow'));
  const body = toolRow.slice(0, toolRow.indexOf('export const PersistedToolRow'));
  assert.equal(body.includes('useState'), false, 'ToolRow must be presentational');
});

test('the panel draws the row through this component rather than its own copy', () => {
  // The stream moved to its own file in #129, so both are read: the panel must not keep a second copy,
  // and the stream must be the one that imports and draws the row.
  const panel = readFileSync('src/renderer/src/agent-panel.tsx', 'utf8') + readFileSync('src/renderer/src/agent-message-stream.tsx', 'utf8');
  assert.match(panel, /import \{ PersistedToolRow \} from '\.\/tool-row'/);
  assert.match(panel, /<PersistedToolRow key=\{message\.id\} message=\{message\} enter=\{entering\.has\(message\.id\)\} \/>/);
  assert.equal(panel.includes('function ToolMessage'), false, 'a second implementation would drift');
  assert.equal(panel.includes('<details className="tool-details">'), false);
});
