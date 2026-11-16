import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';

// The tests are copied to a temp folder before they run, so the repository has to be named explicitly.
const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const RENDERER = path.join(REPO_ROOT, 'src', 'renderer', 'src');

/**
 * Surfaces that must appear in the tree exactly once.
 *
 * This exists because of a near miss on 2026-11-16: two agents saw the same empty mount point within
 * fifteen seconds of each other. Every line either of them would have written was correct, and no
 * type check or unit test can see the difference - React would simply render the panel twice, with two
 * fetches and two "remove" buttons, and the existing tests would still pass because the component did
 * appear.
 *
 * "Exactly once" is the assertion, not "at least once": a duplicate is the failure this is for.
 */
const SURFACES = [
  'App',
  'Sidebar',
  'Topbar',
  'AgentPanel',
  'CommandPalette',
  'SettingsDialog',
  'FindBar',
  'ContextMenu',
  'SpacesBar',
  'Pins',
  'SidebarToolbar',
  'AdblockSettings',
  'PermissionsView',
  'AppearanceSettingsView',
];

/**
 * Components allowed to be mounted more than once, each with the reason.
 *
 * Registered rather than exempted: without this list the first legitimate second mount would turn the
 * whole check into an allowlist and nobody would read it again. The reason has to say what makes the
 * two mounts different places rather than the same place twice.
 */
const MOUNTED_TWICE: Array<{ component: string; places: number; why: string }> = [
  // Empty on purpose today. An entry here is a decision someone made, not a formality.
];

const tsxFiles = (): string[] =>
  readdirSync(RENDERER, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.tsx'))
    .map((entry) => entry.name);

const sourceOf = (file: string): string => readFileSync(path.join(RENDERER, file), 'utf8');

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

const importsOf = (component: string, file: string): boolean =>
  new RegExp(`import[^;]*\\b${component}\\b[^;]*from`, 's').test(sourceOf(file));

test('the scan reads the renderer, so a green here is not the sound of reading nothing', () => {
  const files = tsxFiles();
  assert.ok(files.length >= 10, `expected the renderer's components, found ${files.length} file(s)`);
  assert.ok(SURFACES.length >= 10, `the surface list is too short to be meaningful: ${SURFACES.length}`);

  const found = SURFACES.reduce((total, component) => total + mountsOf(component, files).length, 0);
  assert.ok(found >= 10, `expected most surfaces to be mounted somewhere, found ${found}`);
});

test('every surface is mounted exactly once, so two people cannot both fill the same gap', () => {
  const files = tsxFiles();
  const doubled: string[] = [];

  for (const component of SURFACES) {
    const places = mountsOf(component, files);
    const allowed = MOUNTED_TWICE.find((entry) => entry.component === component)?.places ?? 1;
    if (places.length !== allowed) {
      doubled.push(`${component}: mounted ${places.length} time(s), expected ${allowed} - ${places.join(', ') || 'nowhere'}`);
    }
  }

  assert.deepEqual(doubled, [], `these surfaces are mounted the wrong number of times:\n  ${doubled.join('\n  ')}`);
});

test('a surface that is mounted is also imported where it is mounted', () => {
  const files = tsxFiles();
  const missing: string[] = [];

  for (const component of SURFACES) {
    for (const place of mountsOf(component, files)) {
      // The definition file renders its own subcomponents; this check is about the places that mount
      // a surface from elsewhere.
      if (place === `${component.replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase()}.tsx`) continue;
      if (!importsOf(component, place)) missing.push(`${component} is mounted in ${place} but not imported there`);
    }
  }

  assert.deepEqual(missing, [], `a mount with no import is either dead code or a typo:\n  ${missing.join('\n  ')}`);
});

test('the list cannot rot: a surface that no longer exists is removed from it', () => {
  const files = tsxFiles();
  const stale = SURFACES.filter((component) => mountsOf(component, files).length === 0);

  assert.deepEqual(
    stale,
    [],
    `these names are in the surface list but mounted nowhere - delete them, or the check is being kept green by names:\n  ${stale.join('\n  ')}`,
  );
});

test('a deliberate second mount must say why, in a sentence someone can disagree with', () => {
  const thin = MOUNTED_TWICE.filter((entry) => entry.why.trim().split(/\s+/).filter(Boolean).length < 12).map((entry) => entry.component);

  assert.deepEqual(thin, [], `these entries do not explain why two mounts are two places:\n  ${thin.join('\n  ')}`);
});
