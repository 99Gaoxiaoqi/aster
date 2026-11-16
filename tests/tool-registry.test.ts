import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

/**
 * @kind regression
 * Landed on a clean tree and has never gone red on real code; its reds so far came from planted faults only.
 *
 * Promotion to the detection tag happens only when a real-tree red is recorded here, with the commit.
 * Until then this gate promises "it will not come back", not "it will find the next one".
 */

/**
 * The gate on `TOOL_FUNCTIONS` itself.
 *
 * The other three places a tool must be registered in already have checks:
 *
 *   - the tool list       (`TOOL_FUNCTIONS`)  - this file
 *   - the system prompt   (`agent-prompt.test.ts`) every registered tool is named there
 *   - the UI label table  (`tool-labels.test.ts`) every registered tool has a human label
 *
 * This file covers the one place that had no gate: the array. The failures it looks for are
 * the ones a type system does not catch, because every one of them is still "a valid object":
 *
 *   - the same tool name twice      - the second one silently replaces the first in the model's
 *                                     tool list, so one of the two is dead code nobody notices;
 *   - a name that is not snake_case - it leaks into the UI and into logs as-is;
 *   - an empty description          - the model is told a tool exists but not what it is for;
 *   - `required` naming a property that `properties` does not declare - the model is asked for
 *                                     an argument the schema never defined.
 *
 * The last one is why this file parses the entries instead of grepping them: `required` and
 * `properties` live inside the same object, and only a structural read can tell whether they
 * agree.
 *
 * ## Why the parsing is bounded and checked
 *
 * A gate that reads nothing passes. So: the array is located by brace matching from
 * `const TOOL_FUNCTIONS`, the entry count is asserted to be at least 8, and a matcher control
 * proves the same functions flag a synthetic registry with a known duplicate and a known
 * dangling `required` entry.
 */

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const AGENT_SOURCE = path.join(REPO_ROOT, 'src', 'agent', 'index.ts');

type ToolEntry = {
  source: string;
  name: string;
  description: string;
  required: string[];
  properties: string[];
};

const readSource = (): string => {
  assert.ok(REPO_ROOT, 'ASTER_REPO_ROOT is not set - run the suite through `npm test`');
  assert.ok(existsSync(AGENT_SOURCE), `source not found at ${AGENT_SOURCE}`);
  return readFileSync(AGENT_SOURCE, 'utf8');
};

/** The `TOOL_FUNCTIONS` array literal, from its opening `[` to the matching `]`. */
const toolArray = (source: string): string => {
  const at = source.indexOf('const TOOL_FUNCTIONS');
  assert.notEqual(at, -1, 'TOOL_FUNCTIONS declaration not found - renamed?');
  // The first `[` after the name is the one in the TYPE annotation (`ToolFunction[]`), not the
  // array literal. Taking it silently yields `[]`, an empty array that every check below would
  // then pass over - which is exactly what happened on the first run of this file: the sentinel
  // said "found 0 tools" and the real cause was my slice, not the source.
  const equals = source.indexOf('=', at);
  assert.notEqual(equals, -1, 'TOOL_FUNCTIONS has no assignment - the declaration changed shape');
  const open = source.indexOf('[', equals);
  assert.notEqual(open, -1, 'TOOL_FUNCTIONS is not an array literal any more');

  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    const char = source[index];
    if (char === '[') depth += 1;
    else if (char === ']') {
      depth -= 1;
      if (depth === 0) return source.slice(open, index + 1);
    }
  }
  assert.fail('unbalanced brackets after TOOL_FUNCTIONS - the slice would swallow the rest of the file');
};

/** Split the array into its top-level object literals. */
const entries = (array: string): string[] => {
  const found: string[] = [];
  let depth = 0;
  let start = -1;
  for (let index = 0; index < array.length; index += 1) {
    const char = array[index];
    if (char === '{') {
      depth += 1;
      if (depth === 1) start = index;
    } else if (char === '}') {
      if (depth === 1 && start !== -1) found.push(array.slice(start, index + 1));
      depth -= 1;
    }
  }
  assert.equal(depth, 0, 'the brace depth did not return to zero - the split is wrong');
  return found;
};

const parseEntry = (source: string): ToolEntry => {
  const name = /name:\s*'([^']*)'/.exec(source)?.[1] ?? '';
  const description = /description:\s*\n?\s*'((?:[^'\\]|\\.)*)'/.exec(source)?.[1] ?? '';
  const requiredBlock = /required:\s*\[([^\]]*)\]/.exec(source)?.[1] ?? '';
  const required = [...requiredBlock.matchAll(/'([^']+)'/g)].map((match) => match[1] ?? '');

  // The keys directly under `properties: {`, not the nested `type:`/`description:` of each one.
  const propertiesAt = source.indexOf('properties:');
  const properties: string[] = [];
  if (propertiesAt !== -1) {
    const open = source.indexOf('{', propertiesAt);
    let depth = 0;
    for (let index = open; index < source.length; index += 1) {
      const char = source[index];
      if (char === '{') depth += 1;
      else if (char === '}') depth -= 1;
      else if (depth === 1 && /[a-zA-Z_]/.test(char) && !/[a-zA-Z0-9_]/.test(source[index - 1] ?? '')) {
        const rest = source.slice(index);
        const key = /^([a-zA-Z_][a-zA-Z0-9_]*)\s*:/.exec(rest)?.[1];
        if (key) properties.push(key);
      }
      if (depth === 0) break;
    }
  }
  return { source, name, description, required, properties };
};

const parseRegistry = (source: string): ToolEntry[] => entries(toolArray(source)).map(parseEntry);

/** Everything the gate knows how to complain about, as a list of sentences. */
const problemsIn = (registry: ToolEntry[]): string[] => {
  const problems: string[] = [];
  const seen = new Set<string>();
  for (const tool of registry) {
    if (!tool.name) problems.push('an entry has no name');
    if (seen.has(tool.name)) problems.push(`duplicate tool name: ${tool.name}`);
    seen.add(tool.name);

    if (!/^[a-z][a-z0-9_]*$/.test(tool.name)) problems.push(`tool name is not snake_case: "${tool.name}"`);
    if (tool.description.trim().length < 20) {
      problems.push(`${tool.name || '(unnamed)'} has a description of ${tool.description.trim().length} characters - the model is told the tool exists but not what it is for`);
    }
    for (const argument of tool.required) {
      if (!tool.properties.includes(argument)) {
        problems.push(`${tool.name} requires "${argument}", which is not declared in properties (${tool.properties.join(', ') || 'none'})`);
      }
    }
  }
  return problems;
};

test('the parser reads the real registry (a check that reads nothing must not pass)', () => {
  const registry = parseRegistry(readSource());
  assert.ok(registry.length >= 8, `expected at least 8 tools, found ${registry.length} - the parser is not reading the array`);
  assert.ok(
    registry.every((tool) => tool.name.length > 0),
    'at least one entry has no parsed name - the entry split is wrong, not the source',
  );
  // A sentinel that must be inside what we parsed, so a truncated slice cannot pass on a
  // different day for the wrong reason.
  assert.ok(
    registry.some((tool) => tool.name === 'fetch_page'),
    'fetch_page is missing from the parsed registry - the parser is looking at the wrong place',
  );
});

test('every tool name is unique, snake_case, and carries a usable description', () => {
  const problems = problemsIn(parseRegistry(readSource()));
  assert.deepEqual(problems, [], problems.join(' | '));
});

test('the matcher control: a duplicate and a dangling required argument are both reported', () => {
  const guilty = parseRegistry(`
const TOOL_FUNCTIONS: ToolFunction[] = [
  {
    name: 'alpha_tool',
    description: 'A description long enough to pass the length check on purpose.',
    parameters: { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] }
  },
  {
    name: 'alpha_tool',
    description: 'A second entry that reuses the same name, which is the point of this case.',
    parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id', 'nope'] }
  }
]
`);
  const problems = problemsIn(guilty);
  assert.ok(problems.some((line) => line.includes('duplicate tool name: alpha_tool')), `expected a duplicate complaint, got: ${problems.join(' | ')}`);
  assert.ok(problems.some((line) => line.includes('requires "nope"')), `expected a dangling required complaint, got: ${problems.join(' | ')}`);

  // Negative control: the same checker on a clean registry must say nothing, otherwise a
  // checker that complains about everything would pass the assertions above.
  const innocent = parseRegistry(`
const TOOL_FUNCTIONS: ToolFunction[] = [
  {
    name: 'beta_tool',
    description: 'A description long enough to pass the length check on purpose.',
    parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] }
  }
]
`);
  assert.deepEqual(problemsIn(innocent), []);
});
