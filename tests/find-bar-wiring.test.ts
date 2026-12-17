/**
 * @kind detection
 *
 * The find bar exists, so now the four ways it can be half-wired need to be visible.
 *
 * Today's most expensive failure shape is not a wrong line, it is a correct module nobody calls:
 * `shortcuts.ts` with no caller, `use-apply-appearance.ts` written twice, a helper defined and never
 * invoked. A find bar is the same setup - a component, a store flag, a palette branch, a set of CSS
 * classes - and any one of the four can be missing while everything type-checks.
 *
 * Asserted here:
 *   1. it is mounted in the app root (a component nobody renders is a dead file);
 *   2. every class it uses exists in the stylesheet (otherwise it renders unstyled and nothing says so);
 *   3. it never hides the page - that is the difference between a find bar and a modal;
 *   4. the flag it reads is the flag the store declares, and it is classified "not modal".
 *
 * Not asserted: that a search actually highlights text in a page. That needs a window and a real
 * `webContents.findInPage`, and no amount of reading source can stand in for it.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

import { codeOnly, effectiveLines } from './support/source-window.js';

import { findBarStatus } from '../src/renderer/src/find-bar-status';
import { en, zhCN } from '../src/renderer/src/messages';

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8');

/**
 * Comments in this file's subject talk about the thing being checked - "never calls setPageHidden" is
 * a sentence a reviewer wants and a matcher must not see. Stripped before every text assertion, which
 * is the same rule the stylesheet checks already follow.
 *
 * The stripping is the shared `codeOnly`, not a local regular expression: a `/*` opened anywhere also ate
 * `anchor.search(/[^/*]/)` and `'://*.'` - thirty real lines each - and a shortened window is the failure with
 * no reading attached.
 */
const code = (rel: string): string => codeOnly(read(rel));

const FIND_BAR = 'src/renderer/src/find-bar.tsx';
const APP = 'src/renderer/src/App.tsx';
const STORE = 'src/renderer/src/store.ts';
const STYLES = 'src/renderer/src/styles.css';

test('the find bar is mounted where a user can reach it', () => {
  const app = read(APP);
  const findBar = codeOnly(read(FIND_BAR));

  assert.match(findBar, /export function FindBar\(/, FIND_BAR + ' no longer exports FindBar; rename this check or the component');

  assert.match(app, /import\s*\{[^}]*\bFindBar\b[^}]*\}\s*from\s*['"]\.\/find-bar['"]/, APP + ' does not import FindBar');
  // A line, not a substring: the way to comment a component out in a `.tsx` file is `{/* <FindBar /> */}`,
  // which is neither a `//` nor a `/*` at the start of the line, so the stripped text still contains
  // `<FindBar />`. Measured: with the mount commented, this test used to stay green.
  assert.ok(
    effectiveLines(app).includes('<FindBar />'),
    APP + ' imports FindBar but never renders it, so the file is unreachable'
  );
});

test('every class the bar uses has a rule, or it renders as plain text', () => {
  const findBar = read(FIND_BAR);
  const css = read(STYLES);

  const classNames = [...findBar.matchAll(/className="([^"]+)"/g)].flatMap((match) => match[1].split(/\s+/)).filter(Boolean);
  assert.ok(classNames.length >= 4, 'the scan found ' + classNames.length + ' class names; if it found none this check judges nothing');

  const unstyled = [...new Set(classNames)].filter((name) => !new RegExp('\\.' + name + '(?![\\w-])').test(css));
  assert.deepEqual(
    unstyled,
    [],
    'these classes are used by ' + FIND_BAR + ' but no rule in ' + STYLES + ' mentions them:\n  ' + unstyled.join('\n  '),
  );
});

test('the bar takes space instead of hiding the page', () => {
  const findBar = code(FIND_BAR);

  // The opposite of a modal: the page has to stay visible, because the page is what is being searched.
  assert.doesNotMatch(
    findBar,
    /setPageHidden/,
    'the find bar hides the page; a find bar that hides its page hides the text it was opened to find',
  );

  // And the shell has to give it a row rather than layering it over the page.
  const css = read(STYLES);
  assert.match(css, /\.page-wrap\s*\{[^}]*display:\s*flex/, STYLES + ' no longer makes .page-wrap a flex column, so the bar would overlay the page');
  assert.match(css, /\.page\s*\{[^}]*flex:\s*1/, STYLES + ' no longer lets .page shrink for the bar');
});

test('the bar reads the same flags the store declares', () => {
  const findBar = read(FIND_BAR);
  const store = read(STORE);

  assert.match(store, /^\s{2}findOpen:\s*boolean$/m, STORE + ' no longer declares findOpen; the bar would read a field that does not exist');
  assert.match(store, /setFindOpen:\s*\(/, STORE + ' no longer declares setFindOpen; nothing could open the bar');
  assert.match(findBar, /state\.findOpen/, FIND_BAR + ' does not read findOpen, so it cannot be opened from the palette');
  assert.match(findBar, /state\.setFindOpen/, FIND_BAR + ' cannot close itself, so Escape would do nothing');
});

test('the palette branch that opens it still exists', () => {
  const palette = read('src/renderer/src/command-palette.tsx');
  assert.match(
    palette,
    /case\s+'find:open':[\s\S]{0,200}?setFindOpen\(true\)/,
    'the find:open branch is gone, so the action opens nothing',
  );
});

test('the bridge calls live in one place, so a renamed channel is one edit', () => {
  const findBar = code(FIND_BAR);

  // Exactly one place touches `window.aster` - the accessor - and every call goes through the `bridge`
  // object. A second accessor in a handler means a rename has to be found by grep instead of by reading
  // one function.
  const touches = [...findBar.matchAll(/window\.aster\b/g)].length;
  assert.equal(touches, 1, 'window.aster is touched ' + touches + ' times; the accessor should be the only one');
  assert.match(findBar, /const findApi = \(\) => window\.aster\.find/, 'the accessor is gone or no longer reads .find');

  const calls = [...findBar.matchAll(/findApi\(\)\./g)].length;
  assert.ok(calls >= 2, 'the bar reaches the bridge ' + calls + ' time(s); open and close both go through it');
});

/**
 * "No results" and "nothing was asked" must not look the same.
 *
 * While `aster:find:*` is unbuilt, the bar's own bridge accessor returns undefined and every search is
 * dropped on the floor. Without a separate state the count would read 无结果 for a query nothing ever
 * received - the same shape as a theme switch that saves a value and repaints nothing, and the same
 * shape as "0 violations" from a config that compiled no files.
 *
 * Three states, three strings: not wired, no results, n / m.
 */
test('the bar can tell "not wired" from "no results"', () => {
  const findBar = code(FIND_BAR);

  // The three states still have to be three states. The channel exists now, so `available()` reads the
  // real object - but a preload that lost the member must still read as "nothing was asked", not as
  // "no matches", which is why the branch and the string stay.
  assert.match(findBar, /available:\s*\(\)[^}]*typeof/, 'the bridge no longer reports whether anything is listening')
  // Behaviour, not shape. The first version of these three lines asserted the text of the ternary, so
  // extracting the same logic into a helper would have reddened them while the behaviour stayed correct.
  assert.deepEqual(
    [
      findBarStatus(null, { current: 0, total: 0 }),
      findBarStatus(false, { current: 0, total: 0 }),
      findBarStatus(true, { current: 0, total: 0 }),
      findBarStatus(true, { current: 2, total: 7 }),
    ],
    ['probing', 'not-wired', 'none', 'count'],
  )
  assert.match(findBar, /useState<boolean \| null>\(null\)/, 'the probe state must be able to say "not looked yet"')
  assert.doesNotMatch(findBar, /useState\(true\)/, 'the bar must not claim the query is wired before probing')
  assert.match(findBar, /findBarStatus\(wired, result\)/, 'the markup must ask the helper instead of deciding for itself')
  // These two states must still read differently. Before the catalogs that was checked by looking for two
  // Chinese strings in this file; those strings now live in the catalog, so the check moves with them:
  // the component must ask for two distinct keys, and those keys must not translate to the same words.
  assert.match(findBar, /t\('find\.notWired'\)/, 'the bar no longer asks the catalog for the not-wired wording')
  assert.match(findBar, /t\('find\.none'\)/, 'the bar no longer asks the catalog for the no-results wording')
  assert.notEqual(
    zhCN['find.notWired'],
    zhCN['find.none'],
    'one string for two states is the defect this test exists for'
  )
  assert.notEqual(en['find.notWired'], en['find.none'], 'and the same must hold in the other language')
})

/**
 * The chain, now that it exists.
 *
 * This file used to say a real search could not be asserted without a window. The *highlight* still
 * cannot be - that is Chromium's - but every link before it can: the component calls the preload, the
 * preload names a channel, main handles that channel, and main's handler is the thing that calls
 * `findInPage`. A break in any link leaves the bar looking fine and doing nothing, which is exactly
 * what this chain was before.
 */
test('the whole chain from the bar to findInPage is connected', () => {
  const findBar = code(FIND_BAR);
  const preload = code('src/preload/index.ts');
  const main = handlerCorpus();

  // 1. the component calls start and stop
  assert.match(findBar, /findApi\(\)\.start\(/, 'the bar never starts a search')
  assert.match(findBar, /findApi\(\)\.stop\(/, 'the bar never stops one')

  // 2. the preload exposes them on the channels main has to answer
  assert.match(preload, /invoke\('aster:find:start'/, 'the preload does not call aster:find:start')
  assert.match(preload, /invoke\('aster:find:stop'/, 'the preload does not call aster:find:stop')

  // 3. main handles both, and the start handler is what calls findInPage
  assert.match(main, /handleIpc\('aster:find:start'/, 'nothing in main answers aster:find:start')
  assert.match(main, /handleIpc\('aster:find:stop'/, 'nothing in main answers aster:find:stop')
  assert.match(main, /findInPage\(/, 'main never calls findInPage, so the channel answers without searching')

  // 4. the result travels back on one name, spelled the same on both sides
  assert.match(main, /send\('aster:find:result'/, 'main never emits the count')
  assert.match(preload, /on\('aster:find:result'/, 'the preload listens for a different event')
})

/** Every file that may register a handler: the root plus one file per family under `src/main/ipc/`. */
const handlerCorpus = (): string => {
  // `code` takes a path in this file, so the corpus is one code() per file.
  const paths = ['src/main/index.ts']
  for (const name of readdirSync(path.join(REPO_ROOT, 'src/main/ipc'))) {
    if (name.endsWith('.ts')) paths.push(`src/main/ipc/${name}`)
  }
  return paths.map(code).join('\n')
}
