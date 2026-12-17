import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TOOL_FUNCTIONS } from '../src/agent/tools/definitions';

/**
 * A tool that is registered but never mentioned in the system prompt is a tool the model
 * will not call: it picks tools from the prompt, not from the function table. That
 * failure has no error message and no red test - the tool simply never runs.
 *
 * This test reads the agent source and compares two *specific regions*: the
 * `SYSTEM_PROMPT` template literal and the `TOOL_FUNCTIONS` array. Matching tool names
 * against the whole file would prove nothing, because the registry is in that same file;
 * the point is that the names must appear inside the prompt text specifically.
 *
 * The source is read as text on purpose: the prompt is not exported, and this must not be
 * the reason someone exports it "for the test". The tool list is imported rather than scraped
 * since #106 moved it to `agent/tools/definitions.ts`: it moved for a structural reason, not
 * for this test, and scraping a file it no longer lives in would have been a silent pass.
 */
// The compiled tests live outside the repository, so the repository path cannot be
// inferred from __dirname any more. It is passed in explicitly instead of guessed: a
// guess that is one level off still resolves to a real directory, and the test would
// then read a different file and pass for the wrong reason.
const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const SOURCE_PATH = path.join(REPO_ROOT, 'src', 'agent', 'system-prompt.ts');

test('the repository anchor is explicit and actually points at the agent source', () => {
  if (!REPO_ROOT) {
    throw new Error(
      'ASTER_REPO_ROOT is not set. Run the suite through `npm test`, or set it yourself: ' +
        'the tests no longer sit inside the repository and will not guess where it is.',
    );
  }
  assert.ok(path.isAbsolute(REPO_ROOT), `ASTER_REPO_ROOT must be an absolute path, got ${JSON.stringify(REPO_ROOT)}`);
  assert.ok(
    existsSync(SOURCE_PATH),
    `ASTER_REPO_ROOT points at ${REPO_ROOT}, but ${SOURCE_PATH} does not exist - the anchor is wrong`,
  );
});

const readSource = (): string => {
  // Fail loudly rather than skip: a path change must not silently turn this into a pass.
  assert.ok(existsSync(SOURCE_PATH), `agent source not found at ${SOURCE_PATH}`);
  return readFileSync(SOURCE_PATH, 'utf8');
};

/** Returns the prompt surface: the base literal plus the function that composes it conditionally. */
const extractPrompt = (source: string): string => {
  const marker = 'const SYSTEM_PROMPT = ';
  const at = source.indexOf(marker);
  assert.notEqual(at, -1, 'SYSTEM_PROMPT declaration not found - did it get renamed?');
  const open = source.indexOf('`', at);
  assert.notEqual(open, -1, 'SYSTEM_PROMPT is not a template literal any more');
  let close = -1;
  for (let index = open + 1; index < source.length; index += 1) {
    if (source[index] !== '`') continue;
    if (source[index - 1] === '\\') continue;
    close = index;
    break;
  }
  assert.notEqual(close, -1, 'unterminated SYSTEM_PROMPT template literal');
  // Some tools are named only when they exist: `web_search` has no key on many installs, and a
  // prompt that names it anyway teaches the model to call a tool the function table does not hold.
  // The conditional sentence lives in `buildSystemPrompt`, so that function is part of what the model sees.
  const fnAt = source.indexOf('function buildSystemPrompt(');
  assert.notEqual(fnAt, -1, 'buildSystemPrompt not found - did it get renamed?');
  const fnEnd = source.indexOf('\n}', fnAt);
  assert.notEqual(fnEnd, -1, 'could not find the end of buildSystemPrompt');
  return source.slice(open + 1, close) + '\n' + source.slice(fnAt, fnEnd);
};

const toolNames = (): string[] => TOOL_FUNCTIONS.map((tool) => tool.name);

test('the extraction itself is not empty (a check that reads nothing must not pass)', () => {
  const source = readSource();
  const prompt = extractPrompt(source);
  const names = toolNames();
  assert.ok(prompt.length > 100, `prompt looks empty: ${prompt.length} chars`);
  assert.ok(names.length >= 5, `expected at least 5 registered tools, found ${names.length}`);
  assert.ok(names.includes('fetch_page'), 'fetch_page should be a registered tool');
});

test('every registered tool is named in the system prompt', () => {
  const source = readSource();
  const prompt = extractPrompt(source);
  const missing = toolNames().filter((name) => !prompt.includes(name));
  assert.deepEqual(
    missing,
    [],
    `these tools are registered but never named in the system prompt, so the model has no reason to call them: ${missing.join(', ')}`,
  );
});

test('the previous check can fail: a name that is not a tool is not in the prompt', () => {
  // Without this, "every tool is in the prompt" could be passing because the prompt
  // match is loose enough to accept anything.
  const prompt = extractPrompt(readSource());
  assert.equal(prompt.includes('definitely_not_a_registered_tool'), false);
});