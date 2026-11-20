import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/**
 * A tool has to be registered in three places to be usable:
 *
 *   1. `TOOL_FUNCTIONS` in `src/agent/index.ts`  - the model can call it
 *   2. `SYSTEM_PROMPT`  in `src/agent/index.ts`  - the model knows it exists  (agent-prompt.test.ts)
 *   3. `toolLabel()`    in `tool-row-model.ts` - the user sees human words instead of snake_case
 *
 * Place 3 moved on 2026-11-19: it used to live in `agent-panel.tsx`, and now the row's words are decided in
 * `tool-row-model.ts` so that the failure line can be tested without React. The guard moved with it - the
 * function is still defined once, and this file still reads it as text rather than importing it.
 *
 * Place 3 had no guard, and on 2026-11-15 three tools (`fetch_page`, `list_skills`,
 * `read_skill`) sat in the table with no label, so the UI showed `fetch_page` where every
 * other tool showed `Reading page`. Nobody noticed until an unrelated accessibility change
 * made the card name visible.
 *
 * The source is read as text on purpose: neither the tool list nor `toolLabel` is exported,
 * and exporting production code so that a test can import it would let the test reshape the
 * product. Both sides are extracted by POSITION - searching the whole file for `name ===`
 * would also match unrelated variables in a 400-line component, which is the "the word is
 * there so the thing is there" mistake.
 */
const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const AGENT_SOURCE = path.join(REPO_ROOT, 'src', 'agent', 'index.ts');
const PANEL_SOURCE = path.join(REPO_ROOT, 'src', 'renderer', 'src', 'tool-row-model.ts');

const readSource = (file: string): string => {
  assert.ok(REPO_ROOT, 'ASTER_REPO_ROOT is not set - run the suite through `npm test`');
  assert.ok(existsSync(file), `source not found at ${file}`);
  return readFileSync(file, 'utf8');
};

/** The `TOOL_FUNCTIONS` array literal, from its opening `[` to the closing `\n]`. */
const toolBlock = (source: string): string => {
  const at = source.indexOf('const TOOL_FUNCTIONS');
  assert.notEqual(at, -1, 'TOOL_FUNCTIONS declaration not found - renamed?');
  const open = source.indexOf('[', at);
  assert.notEqual(open, -1, 'TOOL_FUNCTIONS is not an array literal any more');
  const close = source.indexOf('\n]', open);
  assert.notEqual(close, -1, 'could not find the end of the TOOL_FUNCTIONS array');
  return source.slice(open, close);
};

/** The `toolLabel` function body, from its `{` to the `\n}` that closes it. */
const labelBlock = (source: string): string => {
  // Arrow form (`export const toolLabel = (name: string): string => {`) after the move; the `{` search
  // below is the same for both spellings, so only the declaration search had to learn the new shape.
  const at = source.indexOf('toolLabel = (');
  assert.notEqual(at, -1, 'toolLabel not found - renamed?');
  const open = source.indexOf('{', at);
  assert.notEqual(open, -1, 'toolLabel is not a block any more');
  const close = source.indexOf('\n}', open);
  assert.notEqual(close, -1, 'could not find the end of toolLabel');
  const block = source.slice(open, close);
  // A slice that swallowed the rest of the file would still "work" and would then match
  // anything, so bound it: one small function, not the component.
  assert.ok(block.length < 4000, `toolLabel block is suspiciously large (${block.length} chars) - the slice is wrong`);
  return block;
};

const names = (block: string, pattern: RegExp): string[] => [
  ...new Set([...block.matchAll(pattern)].map((match) => match[1] ?? '')),
];

const registeredTools = (source: string): string[] => names(toolBlock(source), /name:\s*'([a-z][a-z0-9_]*)'/g);
const labelledTools = (source: string): string[] => names(labelBlock(source), /name === '([a-z][a-z0-9_]*)'/g);

test('the extraction itself is not empty (a check that reads nothing must not pass)', () => {
  const tools = registeredTools(readSource(AGENT_SOURCE));
  const labels = labelledTools(readSource(PANEL_SOURCE));
  assert.ok(tools.length >= 5, `expected at least 5 registered tools, found ${tools.length}`);
  assert.ok(labels.length >= 5, `expected at least 5 labelled tools, found ${labels.length}`);
  assert.ok(tools.includes('fetch_page'), 'fetch_page should be a registered tool');
});

test('every registered tool has a human label', () => {
  const tools = registeredTools(readSource(AGENT_SOURCE));
  const labels = labelledTools(readSource(PANEL_SOURCE));
  const missing = tools.filter((tool) => !labels.includes(tool));
  assert.deepEqual(
    missing,
    [],
    `these tools are registered but have no label in toolLabel(), so the UI shows the raw snake_case name: ${missing.join(', ')}`,
  );
});

test('every label belongs to a registered tool', () => {
  // A label with no tool is dead code: the tool was removed or renamed and the branch was
  // left behind. Same class as a keyframes block nobody animates.
  const tools = registeredTools(readSource(AGENT_SOURCE));
  const labels = labelledTools(readSource(PANEL_SOURCE));
  const extra = labels.filter((label) => !tools.includes(label));
  assert.deepEqual(extra, [], `these labels point at tools that are not registered (dead branches): ${extra.join(', ')}`);
});

test('the label slice is bounded: an invented name is not "found" in it', () => {
  // Proves the two checks above are actually looking at the toolLabel body and not at the
  // whole file, which would make them pass for the wrong reason.
  const labels = labelledTools(readSource(PANEL_SOURCE));
  assert.equal(labels.includes('definitely_not_a_tool'), false);
  assert.equal(labels.length < 40, true, `labelled tools (${labels.length}) looks like the whole file was scanned`);
});