/**
 * @kind detection
 *
 * The settings surface offers a theme switch and a font size. Both only become visible if
 * `styles.css` answers the two names this batch introduced - if it does not, the switch saves a value,
 * reports success, and changes nothing on screen. That is the failure this file exists to catch: the
 * store's tests prove the value is kept, and only this one proves the value is *used*.
 *
 * Went red on the real tree at `90d7074`: `styles.css` has no `[data-theme=...]` rule and no
 * `--font-scale` consumer, while the settings dialog already saves both. The red is the finding, not a
 * mistake - it is cleared by adding the rules, not by relaxing this file.
 */
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { codeOnly, effectiveLines } from './support/source-window.js';
import {
  FONT_SCALE_VAR,
  THEME_ATTR,
  THEME_COLOR_ATTR,
  THEME_ENABLED,
  applyAppearance,
  clearAppearance,
  watchSystemTheme,
} from '../src/renderer/src/apply-appearance';
import { APPEARANCE_DEFAULTS } from '../src/main/settings-rules';
import { THEME_COLORS } from '../src/shared/types';

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const STYLES = 'src/renderer/src/styles.css';

const stylesheet = (): string => readFileSync(path.join(REPO_ROOT, STYLES), 'utf8');

/** The smallest root a DOM-free test can pass; records what was written instead of doing it. */
const fakeRoot = () => {
  const attributes = new Map<string, string>();
  const properties = new Map<string, string>();
  return {
    attributes,
    properties,
    setAttribute: (name: string, value: string) => void attributes.set(name, value),
    removeAttribute: (name: string) => void attributes.delete(name),
    style: {
      setProperty: (name: string, value: string) => void properties.set(name, value),
      removeProperty: (name: string) => void properties.delete(name),
    },
  };
};

test('the scale always reaches the root, and the theme only when a switch exists', () => {
  const root = fakeRoot();
  applyAppearance({ theme: 'dark', themeColor: 'lavender', fontScale: 1.2 }, root);

  assert.equal(
    root.properties.get(FONT_SCALE_VAR),
    '1.2',
    'a unit here would make the stylesheet divide to recover the ratio',
  );
  assert.equal(
    root.attributes.get(THEME_ATTR),
    THEME_ENABLED ? 'dark' : undefined,
    'the theme attribute must follow THEME_ENABLED, so the page never claims a theme it cannot paint',
  );
  assert.equal(
    root.attributes.get(THEME_COLOR_ATTR),
    'lavender',
    'the accent family is written as its own attribute; folding it into data-theme would multiply the modes',
  );
});

/**
 * The switch and the stylesheet have to agree in both directions, and this is the only place that
 * says so. A one-way check ("if we write the attribute, there must be rules") misses the case where
 * somebody adds the dark palette and forgets to turn the switch back on - the feature would exist and
 * be unreachable. Written as equality so neither half can move alone.
 */
test('the theme switch is offered exactly when the stylesheet can honour it', () => {
  const css = stylesheet();
  const rules = [...css.matchAll(new RegExp('\\[' + THEME_ATTR + '=', 'g'))].length;
  const supported = rules > 0;

  assert.equal(
    THEME_ENABLED,
    supported,
    supported
      ? `${STYLES} has ${rules} [${THEME_ATTR}=...] rule(s) but THEME_ENABLED is false - the dark palette exists and nobody can reach it`
      : `THEME_ENABLED is true but ${STYLES} has no [${THEME_ATTR}=...] rule - the switch would save a value and change nothing on screen`,
  );
});

test('the stylesheet consumes the font scale this file writes', () => {
  const css = stylesheet();
  const uses = [...css.matchAll(new RegExp('var\\(\\s*' + FONT_SCALE_VAR.replace(/-/g, '\\-') + '\\s*\\)', 'g'))].length;
  assert.ok(
    uses > 0,
    `the settings surface writes ${FONT_SCALE_VAR}, but nothing in ${STYLES} reads it with var() - ` +
      'changing the size would save a number and leave every label the same size',
  );
});

test('clearing removes both, so a failed apply cannot leave a half-styled root', () => {
  const root = fakeRoot();
  applyAppearance({ theme: 'light', themeColor: 'mint', fontScale: 1 }, root);
  clearAppearance(root);

  assert.equal(root.attributes.get(THEME_ATTR), undefined);
  assert.equal(root.attributes.get(THEME_COLOR_ATTR), undefined);
  assert.equal(root.properties.get(FONT_SCALE_VAR), undefined);
  assert.equal(root.attributes.size, 0);
  assert.equal(root.properties.size, 0);
});

/**
 * The two channels this surface calls by name. They are strings at both ends, so renaming one side
 * leaves the other compiling happily and failing at runtime with "no handler registered" - which the
 * user sees as a settings page that never loads. Cheap to check, and the check is only worth trusting
 * if it can also fail: the last assertion searches for a channel that must not exist.
 *
 * Read as code: every assertion here is "this call or registration is at this site", and a commented-out one
 * carries the same characters. Stripped by the shared helper, not by a local expression.
 */
const source = (rel: string): string => codeOnly(readFileSync(path.join(REPO_ROOT, rel), 'utf8'));

/** Every file that may register a handler: the root plus one file per family under `src/main/ipc/`. */
const handlerCorpus = (): string => {
  const files = [source('src/main/index.ts')];
  for (const name of readdirSync(path.join(REPO_ROOT, 'src/main/ipc'))) {
    if (name.endsWith('.ts')) files.push(source(`src/main/ipc/${name}`));
  }
  return files.join('\n');
};

/**
 * The surface and its startup application have to be reachable from the app root.
 *
 * This is the failure the batch keeps producing: a module that exists, type-checks, has tests, and is
 * imported by nothing. Noel's context menu was one case (four kinds, one wired), Susan's shortcuts were
 * another (table and module in place, one missing call), and the settings surface is the third - five
 * keys saved correctly and a user who cannot open the page. A test that only checks the module is the
 * reason all three survived as long as they did.
 */
test('the settings surface is mounted where a user can reach it', () => {
  const app = source('src/renderer/src/App.tsx');
  const lines = effectiveLines(readFileSync(path.join(REPO_ROOT, 'src/renderer/src/App.tsx'), 'utf8'));
  const missing: string[] = [];
  // A line, not a substring: `SettingsPage` is also in the import, so the substring check stayed green with
  // the mount commented out - and a commented-out mount is `{/* <SettingsPage /> */}`, which is not a `//`.
  if (!lines.includes('<SettingsPage />')) {
    missing.push('App.tsx never renders <SettingsPage />, so the five keys are saved but unreachable');
  }
  if (!app.includes('useApplyAppearance')) {
    missing.push('App.tsx never calls useApplyAppearance(), so a stored scale only applies after visiting the page');
  }
  assert.deepEqual(missing, [], missing.join('\n'));
});

/**
 * Exactly one copy of the startup hook.
 *
 * It existed twice for a few minutes: as a module and again inline in the app root, because two people
 * wired the same requirement at the same time. Both worked, so nothing failed - which is precisely how
 * the day's duplicate-fact problems started (two ACTIONS tables, two appearance types, two names for
 * one ownership flag). Counted rather than described, so a third copy cannot arrive quietly.
 */
test('the startup hook has one implementation, not two', () => {
  const app = source('src/renderer/src/App.tsx');
  const asModule = existsSync(path.join(REPO_ROOT, 'src/renderer/src/use-apply-appearance.ts'));
  const inline = app.includes('function useApplyAppearance');
  const copies = Number(asModule) + Number(inline);

  assert.equal(
    copies + (inline || asModule ? 0 : 1),
    1,
    copies === 0
      ? 'the startup hook is not implemented anywhere, so a stored scale is never applied on launch'
      : 'the startup hook exists twice: once as use-apply-appearance.ts and once inline in App.tsx - delete one',
  );
});

test('both ends of the settings channels still agree on their names', () => {
  const preload = source('src/preload/index.ts');
  // The family may live in the composition root or under `src/main/ipc/` (#92). Reading only
  // `index.ts` would make this pass by finding the channel nowhere.
  const main = handlerCorpus();

  const channels = ['aster:settings:read', 'aster:settings:write'];
  const missing: string[] = [];
  for (const channel of channels) {
    if (!preload.includes("invoke('" + channel + "'")) missing.push(channel + ' (preload never invokes it)');
    if (!main.includes("handleIpc('" + channel + "'")) missing.push(channel + ' (main never handles it)');
  }

  assert.deepEqual(missing, [], 'a channel used by the settings surface is not wired on both ends:\n  ' + missing.join('\n  '));
});

test('the search above can fail, so its silence means something', () => {
  const main = handlerCorpus();
  assert.equal(main.includes("handleIpc('aster:settings:does-not-exist'"), false, 'the matcher must be able to miss');
  assert.equal(main.includes("handleIpc('aster:settings:read'"), true, 'and it must be able to hit');
});

/**
 * A theme entry is a promise that picking it changes the screen.
 *
 * `THEME_ENABLED` is one flag for the whole row, so it cannot say "light works, dark does not". The
 * owner's decision is that dark is P3, which means the day someone flips `THEME_ENABLED` without
 * adding a dark palette the row turns into exactly the fake switch they ruled out: a control that
 * saves `dark` and repaints nothing.
 *
 * Two things asserted, one per state of the flag:
 *   - flag off  -> the options must be behind the flag (a `{THEME_ENABLED ? ...}` guard), not merely
 *                  disabled, so nothing on the page can be picked and ignored;
 *   - flag on   -> every offered value except `system` must have its own `[data-theme='value']` rule.
 */
test('nobody can pick a theme value that no rule paints', () => {
  const css = stylesheet();
  const settings = source('src/renderer/src/settings.tsx');
  const offered = [...settings.matchAll(/\{\s*value:\s*'(system|light|dark)'/g)].map((match) => match[1]);
  // Read from the file, not from the imported constant: an injected tree cannot change an import, and
  // a check whose branch can never be reached is a check that has never run.
  const flagText = /export const THEME_ENABLED\s*=\s*(true|false)/.exec(source('src/renderer/src/apply-appearance.ts'));
  assert.ok(flagText !== null, 'THEME_ENABLED is no longer a literal in apply-appearance.ts, so this check cannot tell which branch to take');
  const themeEnabled = flagText[1] === 'true';

  assert.ok(offered.length >= 2, 'the theme options scan found ' + offered.length + ' values; if it found none this check judges nothing');

  if (!themeEnabled) {
    assert.match(
      settings,
      /\{THEME_ENABLED \? \(/,
      'the theme options are not behind a THEME_ENABLED guard, so a value that paints nothing is on the page',
    );
    return;
  }

  const painted = new Set([...css.matchAll(/\[data-theme=['"]?(\w+)/g)].map((match) => match[1]));
  const unpainted = offered.filter((value) => value !== 'system' && !painted.has(value));
  assert.deepEqual(
    unpainted,
    [],
    'these theme values are offered but no [data-theme=...] rule paints them:\n  ' + unpainted.join('\n  '),
  );
});

/**
 * The accent families: three choices, and every non-default one has a rule in both modes.
 *
 * The default family (`sky`) is painted by `:root`, so it needs no block of its own - asserting one
 * would make the palette repeat itself and the first repetition is the one that drifts. The other two
 * need both a light and a dark block: a family that only answers in one mode leaves the other half of
 * the window on the previous accent, and that half-theme is worse than no choice.
 */
test('every offered accent family is painted in both modes', () => {
  const css = stylesheet();
  const settings = source('src/renderer/src/settings.tsx');
  const offered = [...settings.matchAll(/\{\s*value:\s*'(sky|lavender|mint)'/g)].map((match) => match[1]);

  assert.deepEqual(
    [...offered].sort(),
    [...THEME_COLORS].sort(),
    'the settings page and the shared id list disagree about which accent families exist',
  );

  const missing: string[] = [];
  for (const family of offered) {
    if (family === APPEARANCE_DEFAULTS.themeColor) continue;
    for (const mode of ['light', 'dark']) {
      const selector = `[data-theme='${mode}'][data-theme-color='${family}']`;
      if (!css.includes(selector)) missing.push(`${selector} (no ${mode} palette for ${family})`);
    }
  }
  assert.deepEqual(missing, [], 'an accent family is offered but no rule paints it:\n  ' + missing.join('\n  '));
});

/**
 * The OS can change its mind while the app is open.
 *
 * The listener is driven by a fake media object, because the behaviour worth testing is not
 * `matchMedia` - it is that a change reaches the callback and that removing the listener stops it. The
 * App.tsx half is read from the file: a helper nothing calls is the "written but never wired" failure
 * this suite keeps finding.
 */
test('a system flip reaches the callback until the listener is removed', () => {
  let matches = false;
  const listeners = new Set<(event: { matches: boolean }) => void>();
  const media = {
    get matches() {
      return matches;
    },
    addEventListener: (_type: 'change', listener: (event: { matches: boolean }) => void) => {
      listeners.add(listener);
    },
    removeEventListener: (_type: 'change', listener: (event: { matches: boolean }) => void) => {
      listeners.delete(listener);
    },
  };
  const seen: boolean[] = [];
  const stop = watchSystemTheme(media, (prefersDark) => seen.push(prefersDark));

  matches = true;
  for (const listener of listeners) listener({ matches: true });
  assert.deepEqual(seen, [true], 'a change while the app is open did not re-apply the theme');

  stop();
  assert.equal(listeners.size, 0, 'the unsubscribe left the listener attached');
  for (const listener of [...listeners]) listener({ matches: false });
  assert.deepEqual(seen, [true], 'a removed listener still repainted the root');

  const app = source('src/renderer/src/App.tsx');
  assert.match(app, /watchSystemTheme\(/, 'App.tsx never subscribes to the system theme, so `system` only updates on restart');
  assert.match(app, /matchMedia\('\(prefers-color-scheme: dark\)'\)/, 'App.tsx no longer reads the OS preference it subscribes to');
});
