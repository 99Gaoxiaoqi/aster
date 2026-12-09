/**
 * @kind regression
 *
 * `*:open` actions must be idempotent: pressing the accelerator opens the surface, every time.
 *
 * This exists because `palette:open` shipped as a toggle (`setPaletteOpen(!state.paletteOpen)`), and the
 * consequence was not "a slightly odd UX" - it was that the feature could not be verified by pressing
 * the key. The same keystroke produced two different results depending on how many times it had been
 * pressed before, and neither result was wrong. An observer sees the panel, tries the key again to
 * confirm, and the panel is gone: the test disproves itself.
 *
 * `agent:toggle` is the deliberate exception and is named here so its presence is a decision, not an
 * oversight: its label says "toggle", and a toggle whose state is not visible somewhere is still a
 * different promise from a key labelled "open".
 *
 * Not every `:open` action is a boolean: `history:open` opens a tab, and the rule it follows is
 * "the tab that already shows it, or a new one" - pressing it twice leaves one history tab, because two
 * copies of the same page each carry their own search and the second is never what somebody meant. So the
 * rule asserted here is narrower and exact - **no `:open` branch may negate state** - because that
 * negation is the only way a keystroke's effect becomes a function of its own history. Requiring "sets
 * something to true" was the first draft and it flagged `history:open` incorrectly; the check was too
 * literal, not the code.
 *
 * Read as text rather than executed: the renderer reducer is a switch over action ids, and the property
 * being asserted - "does this branch ever negate the state it sets" - is visible without a DOM.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { ACTIONS } from '../src/shared/actions';

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const RUNNER = 'src/renderer/src/command-palette.tsx';

/** The body of one `case '<id>':` branch, up to the next `case` or the closing brace. */
const branchFor = (source: string, id: string): string | null => {
  const start = source.indexOf(`case '${id}':`);
  if (start === -1) return null;
  const rest = source.slice(start + `case '${id}':`.length);
  const end = rest.search(/case '[^']+':|\n\s*\}\s*\n\s*\}\)?/);
  return end === -1 ? rest : rest.slice(0, end);
};

test('every *:open action opens; none of them toggles', () => {
  const source = readFileSync(path.join(REPO_ROOT, RUNNER), 'utf8');
  const openActions = ACTIONS.filter((action) => action.id.endsWith(':open')).map((action) => action.id);
  assert.ok(openActions.length >= 2, 'no *:open actions found, so this check judged nothing');

  const problems: string[] = [];
  for (const id of openActions) {
    const branch = branchFor(source, id);
    if (branch === null) {
      problems.push(`${id}: no branch in ${RUNNER}, so the action does nothing when triggered`);
      continue;
    }
    // A negation in the branch is what makes the effect depend on history.
    if (/set[A-Za-z]+\(\s*!/.test(branch)) {
      problems.push(`${id}: the branch negates the state it sets, so pressing the key twice closes what it opened`);
    }
    if (branch.trim().length === 0) {
      problems.push(`${id}: the branch is empty, so the action does nothing when triggered`);
    }
  }

  assert.deepEqual(problems, [], 'an open action must be idempotent:\n  ' + problems.join('\n  '));
});

test('the one action allowed to toggle says so in its name', () => {
  const source = readFileSync(path.join(REPO_ROOT, RUNNER), 'utf8');
  const toggles = ACTIONS.filter((action) => {
    const branch = branchFor(source, action.id);
    return branch !== null && /set[A-Za-z]+\(\s*!/.test(branch);
  }).map((action) => action.id);

  // If this list grows, the new entry is a deliberate decision, not a quiet copy of an old shape.
  assert.deepEqual(toggles, ['agent:toggle'], 'these actions toggle state: ' + toggles.join(', '));
});
