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
 * it type-checks, it passes its own tests, and it looks broken in a way nobody can name.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { codeOnly, effectiveLines } from './support/source-window.js';

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8');

const CHROME = 'src/renderer/src/chrome.tsx';
const STYLES = 'src/renderer/src/styles.css';

const COMPONENTS: Array<{ file: string; component: string; why: string }> = [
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

/**
 * The body of a JSX attribute expression, found by brace matching.
 *
 * A lazy regex was the first attempt and it over-read: it collected `sky` from a neighbouring
 * `data-colour` attribute and the word `this` from a comment. Over-reading here does not fail loudly -
 * it fails as a list of class names nobody can find in the source, which is worse than a miss.
 */
const expressionAt = (source: string, from: number): string => {
  let depth = 0;
  for (let index = from; index < source.length; index += 1) {
    if (source[index] === '{') depth += 1;
    else if (source[index] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(from + 1, index);
    }
  }
  return source.slice(from + 1);
};

/** Every class name a component mentions: plain attributes and both branches of a ternary. */
const classNamesIn = (source: string): Set<string> => {
  const found = new Set<string>();

  for (const match of source.matchAll(/className=\{/g)) {
    const expression = expressionAt(source, match.index + 'className='.length);
    for (const literal of expression.matchAll(/['`]([^'`]*)['`]/g)) {
      for (const name of literal[1].split(/[\s{}?:$]+/)) {
        if (/^[a-z][a-z0-9-]*$/.test(name)) found.add(name);
      }
    }
  }

  for (const match of source.matchAll(/className="([^"]+)"/g)) {
    for (const name of match[1].split(/\s+/)) if (name !== '') found.add(name);
  }

  return found;
};

test('both sidebar components are mounted in the shell', () => {
  const chrome = read(CHROME);

  // Read as code, then as whole lines. A JSX comment is `{/* <SpacesBar /> */}` - one line, and neither
  // `//` nor `/* */` at the start of it - so a substring check over the raw text stays green while the
  // component is not mounted at all. The mount is a line of its own, so ask for the line.
  const lines = effectiveLines(chrome);
  for (const entry of COMPONENTS) {
    const source = codeOnly(read(entry.file));
    assert.match(
      source,
      new RegExp('export function ' + entry.component + '\\('),
      entry.file + ' no longer exports ' + entry.component + '; rename this check or the component',
    );
    const module = entry.file.replace(/^.*\//, '').replace(/\.tsx$/, '');
    assert.ok(
      lines.some((line) => line.startsWith('import ') && line.endsWith("from './" + module + "'")),
      CHROME + ' does not import ' + entry.component,
    );
    assert.ok(lines.includes('<' + entry.component + ' />'), entry.why);
  }
});

test('every class the new components use has a rule', () => {
  const css = read(STYLES);
  const used = new Set<string>();
  for (const entry of COMPONENTS) for (const name of classNamesIn(read(entry.file))) used.add(name);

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
  for (const entry of COMPONENTS) {
    const source = codeOnly(read(entry.file));
    assert.match(source, /if \(!wired\) return null/, entry.file + ' renders a shell when its bridge is missing');
    assert.match(source, /setWired\(false\)/, entry.file + ' never detects a missing bridge');
  }
});
