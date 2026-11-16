/**
 * @kind detection
 *
 * The space bar and the pin strip, wired where a user can reach them - and honest when they are not.
 *
 * Both components have the same shape: they read a bridge that somebody else owns and render `null` when
 * it is missing. That is the right behaviour and also the one that can hide a half-finished feature
 * forever: a bar that renders nothing looks exactly like a bar that was never mounted. So the mount is
 * asserted here, separately from the bridge.
 *
 * The classes are asserted too. A component that uses class names with no rules renders as plain text -
 * it type-checks, it passes its own tests, and it looks broken in a way nobody can name. The find bar had
 * the same check for the same reason, and it is what turned "looks wrong" into a two-line fix.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8');

const CHROME = 'src/renderer/src/chrome.tsx';
const STYLES = 'src/renderer/src/styles.css';

const MOUNTED: Array<{ file: string; component: string; why: string }> = [
  {
    file: 'src/renderer/src/spaces-bar.tsx',
    component: 'SpacesBar',
    why: 'the space switcher is the only way to change spaces; unmounted, the feature does not exist',
  },
  {
    file: 'src/renderer/src/pins.tsx',
    component: 'Pins',
    why: 'the pin strip is the only surface pins appear on; unmounted, a pin can be saved and never seen',
  },
];

test('both sidebar components are mounted in the shell', () => {
  const chrome = read(CHROME);

  for (const entry of MOUNTED) {
    const source = read(entry.file);
    assert.match(
      source,
      new RegExp('export function ' + entry.component + '\\('),
      entry.file + ' no longer exports ' + entry.component + '; rename this check or the component',
    );
    assert.match(chrome, new RegExp("from '\\./" + entry.file.replace(/^.*\//, '').replace(/\.tsx$/, '') + "'"), CHROME + ' does not import ' + entry.component);
    assert.match(chrome, new RegExp('<' + entry.component + '\\s*/>'), entry.why);
  }
});

test('every class the new components use has a rule', () => {
  const css = read(STYLES);
  const used = new Set<string>();

  for (const entry of MOUNTED) {
    for (const match of read(entry.file).matchAll(/className=(?:"([^"]+)"|\{`([^`]+)`\})/g)) {
      const raw = match[1] ?? match[2] ?? '';
      for (const name of raw.split(/[\s{}?:'"`]+/)) {
        // Conditionals like `${active ? 'space-chip-active' : ''}` land here as bare names, which is
        // what we want: both branches are classes the stylesheet has to know about.
        if (/^[a-z][a-z0-9-]*$/.test(name)) used.add(name);
      }
    }
  }

  assert.ok(used.size >= 5, 'the scan found ' + used.size + ' class names; if it found none this check proves nothing');

  const unstyled = [...used].filter((name) => !new RegExp('\\.' + name + '(?![\\w-])').test(css)).sort();
  assert.deepEqual(
    unstyled,
    [],
    'these classes are used by the sidebar components but no rule in ' + STYLES + ' mentions them, so they render as plain text:\n  ' +
      unstyled.join('\n  '),
  );
});

test('a component with no bridge renders nothing rather than an empty shell', () => {
  for (const entry of MOUNTED) {
    const source = read(entry.file);
    assert.match(source, /if \(!wired\) return null/, entry.file + ' renders a shell when its bridge is missing');
    assert.match(source, /setWired\(false\)/, entry.file + ' never detects a missing bridge');
  }
});
