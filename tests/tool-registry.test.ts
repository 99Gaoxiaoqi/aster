import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { TOOL_FUNCTIONS, type ToolFunction } from '../src/agent/tools/definitions';

type ToolEntry = {
  source: string;
  name: string;
  description: string;
  required: string[];
  properties: string[];
};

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
 * The last one is why this file looks inside the entries rather than grep them: `required` and
 * `properties` live in the same object, and only a structural read can tell whether they agree.
 *
 * ## Why it imports the table instead of parsing the source
 *
 * Until #106 the array lived inside `agent/index.ts` and was not exported, so this file located it
 * by brace matching and parsed the text. The table is a module now (`agent/tools/definitions.ts`),
 * and importing it is strictly stronger: the checks run on the objects the agent actually uses,
 * not on a second reading of their text. The sentinel stays - an empty or mis-wired import must
 * still fail loudly - and the matcher control still proves the same functions complain about a
 * known duplicate and a known dangling `required`, now built as objects rather than source text.
 */

const typeToolEntry = (tool: ToolFunction): ToolEntry => ({
  source: tool.name,
  name: tool.name,
  description: tool.description,
  required: [...(tool.parameters.required ?? [])],
  properties: Object.keys(tool.parameters.properties),
});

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
  const registry = TOOL_FUNCTIONS.map(typeToolEntry);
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
  const problems = problemsIn(TOOL_FUNCTIONS.map(typeToolEntry));
  assert.deepEqual(problems, [], problems.join(' | '));
});

test('the matcher control: a duplicate and a dangling required argument are both reported', () => {
  const entry = (name: string, description: string, properties: string[], required: string[]): ToolEntry => ({
    source: name,
    name,
    description,
    required,
    properties,
  });
  const guilty = [
    entry('alpha_tool', 'A description long enough to pass the length check on purpose.', ['url'], ['url']),
    entry('alpha_tool', 'A second entry that reuses the same name, which is the point of this case.', ['id'], ['id', 'nope']),
  ];
  const problems = problemsIn(guilty);
  assert.ok(problems.some((line) => line.includes('duplicate tool name: alpha_tool')), `expected a duplicate complaint, got: ${problems.join(' | ')}`);
  assert.ok(problems.some((line) => line.includes('requires "nope"')), `expected a dangling required complaint, got: ${problems.join(' | ')}`);

  // Negative control: the same checker on a clean registry must say nothing, otherwise a
  // checker that complains about everything would pass the assertions above.
  const innocent = [entry('beta_tool', 'A description long enough to pass the length check on purpose.', ['id'], ['id'])];
  assert.deepEqual(problemsIn(innocent), []);
});
