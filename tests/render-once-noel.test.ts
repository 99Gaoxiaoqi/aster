import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// The tests are copied to a temp folder before they run, so the repository has to be named explicitly.
const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const RENDERER = path.join(REPO_ROOT, 'src', 'renderer', 'src');

/**
 * Files that decide what the window is made of. Everything they import and actually render is a
 * surface, and every surface may appear in the tree exactly once.
 *
 * This exists because of a near miss on 2026-11-16: two agents saw the same empty mount point within
 * fifteen seconds of each other. Every line either of them would have written was correct, and no type
 * check or unit test can see the difference - React would simply render the panel twice, with two
 * fetches and two "remove" buttons, and the existing tests would still pass because the component did
 * appear.
 *
 * The list of surfaces is **derived, not remembered**: a hand-written list would be one more thing to
 * forget to update, and a check that silently stops covering the new panel is worse than no check. A
 * name counts as a surface when a host imports it without `type` and something renders it, which
 * leaves types and helpers out without naming them.
 */
const HOSTS = ['App.tsx', 'settings.tsx', 'chrome.tsx', 'tab-row.tsx'];

/**
 * Components allowed to be mounted more than once, each with the reason.
 *
 * Registered rather than exempted: without this list the first legitimate second mount would turn the
 * whole check into an allowlist and nobody would read it again. The reason has to say what makes the
 * two mounts different places rather than the same place twice.
 */
const MOUNTED_TWICE: Array<{ component: string; places: number; why: string }> = [
  {
    component: 'TabRow',
    places: 4,
    why: 'one row per open tab; four call sites because the strip has four row shapes (ungrouped, inside a collapsed group, inside the agent group, debug) and each shape renders exactly one row per tab in it - four places, not the same place twice. The fourth is the debug row inside `testHooks`, so a build without test hooks renders three; it still counts as a place because it is a real branch, not a copy of another. It became visible to this check when #107 moved it into its own file.'
  },
  {
    component: 'Toggle',
    places: 7,
    why: 'one switch control, rendered once beside each of seven boolean settings; seven rows need the same switch, which is not seven copies of one surface'
  },
  {
    component: 'SavedNotice',
    places: 5,
    why: 'one save confirmation line, rendered once in each pane that writes a setting; five panes share the same notice, which is not five copies of one surface'
  },
  {
    component: 'ResetDefaultButton',
    places: 26,
    why: 'one small reset icon beside each resettable setting row that is off its default; the 26 row sites across the six panes share the same control and each resets only its own key, so these are per-row controls rather than one panel mounted twice'
  },
  {
    component: 'SkillSchedulePicker',
    places: 3,
    why: 'the same three-choice habit control beside each of the three places an offer appears (a reply, the skills page, the address bar); each offer carries its own choice, so these are three forms rather than three copies of one panel'
  },
  {
    component: 'AuthPromptDialog',
    places: 2,
    why: 'the shell window and the separate Little Window are two independent React roots, and each must show proxy or site sign-in over its own page; the two dialogs never mount in the same window'
  }
];

const tsxFiles = (): string[] =>
  readdirSync(RENDERER, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.tsx'))
    .map((entry) => entry.name);

const sourceOf = (file: string): string => readFileSync(path.join(RENDERER, file), 'utf8');

/** Value imports of the host, as written: `import { A, B } from './x'` and `import C from './y'`. */
const importedBy = (host: string): string[] => {
  const source = sourceOf(host);
  const names: string[] = [];
  for (const match of source.matchAll(/import\s+(?!type\b)([^;]+?)\s+from\s+'[^']+'/g)) {
    const clause = match[1];
    const braces = /\{([^}]*)\}/.exec(clause);
    if (!braces) {
      const single = clause.trim().split(/\s+/)[0];
      if (/^[A-Z]/.test(single)) names.push(single);
      continue;
    }
    for (const part of braces[1].split(',')) {
      const name = part.trim().split(/\s+as\s+/).pop() ?? '';
      if (/^[A-Z][A-Za-z0-9_]*$/.test(name)) names.push(name);
    }
  }
  return names;
};

/** Counts real JSX openings: `<FindBar />`, `<FindBar>`, `<FindBar`, but not `<FindBarIcon`. */
const mountsOf = (component: string, files: string[]): string[] => {
  const pattern = new RegExp(`<${component}(?=[\\s/>])`, 'g');
  const places: string[] = [];
  for (const file of files) {
    const count = (sourceOf(file).match(pattern) ?? []).length;
    for (let index = 0; index < count; index += 1) places.push(file);
  }
  return places;
};

const surfaces = (files: string[]): string[] => {
  const candidates = new Set<string>();
  for (const host of HOSTS) {
    for (const name of importedBy(host)) candidates.add(name);
  }
  // A name that nothing renders is a helper or a type, not a surface.
  return [...candidates].filter((name) => mountsOf(name, files).length > 0).sort();
};

test('the scan reads the window, so a green here is not the sound of reading nothing', () => {
  const files = tsxFiles();
  assert.ok(files.length >= 10, `expected the renderer's components, found ${files.length} file(s)`);

  const found = surfaces(files);
  assert.ok(found.length >= 10, `expected the window's surfaces, found only ${found.length}: ${found.join(', ')}`);
  // The three panels P2 and P3 added: if the derivation stops seeing them, it stopped working.
  for (const name of ['SpacesBar', 'Pins', 'SidebarToolbar', 'AdblockSettings', 'PermissionsView']) {
    assert.ok(found.includes(name), `${name} is mounted but the derivation did not see it`);
  }
});

test('every surface is mounted exactly once, so two people cannot both fill the same gap', () => {
  const files = tsxFiles();
  const doubled: string[] = [];

  for (const component of surfaces(files)) {
    const places = mountsOf(component, files);
    const allowed = MOUNTED_TWICE.find((entry) => entry.component === component)?.places ?? 1;
    if (places.length !== allowed) {
      doubled.push(`${component}: mounted ${places.length} time(s), expected ${allowed} - ${places.join(', ')}`);
    }
  }

  assert.deepEqual(doubled, [], `these surfaces are mounted the wrong number of times:\n  ${doubled.join('\n  ')}`);
});

test('a register entry that no longer matches the tree is removed, not left as a permission', () => {
  const files = tsxFiles();
  const stale = MOUNTED_TWICE.filter((entry) => mountsOf(entry.component, files).length !== entry.places).map(
    (entry) => `${entry.component}: registered for ${entry.places} mount(s), tree has ${mountsOf(entry.component, files).length}`,
  );

  assert.deepEqual(stale, [], `these entries no longer describe the tree:\n  ${stale.join('\n  ')}`);
});

test('a deliberate second mount must say why, in a sentence someone can disagree with', () => {
  const thin = MOUNTED_TWICE.filter((entry) => entry.why.trim().split(/\s+/).filter(Boolean).length < 12).map((entry) => entry.component);

  assert.deepEqual(thin, [], `these entries do not explain why two mounts are two places:\n  ${thin.join('\n  ')}`);
});
