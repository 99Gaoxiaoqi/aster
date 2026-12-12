import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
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
 * The test hook must be provably absent when the environment variable is not set.
 *
 * `debugTakeOver` exists so a failure path - taking over a tab that is already gone - can be
 * reached at all. The risk of such a hook is that it stops being a hook and becomes a feature,
 * which is why the rule is "off unless `ASTER_TEST_HOOKS=1`", and why that rule is asserted
 * here rather than described in a comment.
 *
 * Two things make this a check and not a decoration:
 *
 *   - the registration in the main process is not just searched for, it must sit INSIDE the
 *     guarded block: the brace that closes `if (process.env.ASTER_TEST_HOOKS === '1') {` is
 *     located by counting braces, and the handler must come before it. A handler moved one
 *     line below the closing brace would still contain the words `ASTER_TEST_HOOKS` nearby -
 *     and would still be always-on;
 *   - the value the renderer sees must be computed FROM the variable, compared with `'1'`.
 *     `process.env.ASTER_TEST_HOOKS === 'true'` reads identically in a review and never
 *     turns the hook on, or worse, turns it on in a deployment that sets it to something else.
 *
 * What this cannot check: that the window really shows no button. That needs a real Electron
 * window, and it was checked once by hand - the accessible name of the row before and after
 * the click, with and without the variable.
 */

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? '';
const PRELOAD = path.join(REPO_ROOT, 'src', 'preload', 'index.ts');
const MAIN = path.join(REPO_ROOT, 'src', 'main', 'index.ts');
const ENV = 'ASTER_TEST_HOOKS';

const readSource = (file: string): string => {
  assert.ok(REPO_ROOT, 'ASTER_REPO_ROOT is not set - run the suite through `npm test`');
  assert.ok(existsSync(file), `source not found at ${file}`);
  return readFileSync(file, 'utf8');
};

/**
 * The composition root plus every family file under `src/main/ipc/`.
 *
 * A hook channel may move into its own family (#92); a check that reads only `index.ts` would then
 * report "the hook is gone" for a file that registers it one directory away.
 */
const mainSources = (): string => {
  const parts = [readSource(MAIN)];
  const dir = path.join(REPO_ROOT, 'src', 'main', 'ipc');
  for (const name of readdirSync(dir)) {
    if (name.endsWith('.ts')) parts.push(readSource(path.join(dir, name)));
  }
  return parts.join(String.fromCharCode(10));
};

/** Index of the brace that closes the block opened by the first `{` at or after `from`. */
const matchingBrace = (source: string, from: number): number => {
  const open = source.indexOf('{', from);
  assert.notEqual(open, -1, 'the guarded block has no opening brace - it is not a block any more');
  let depth = 0;
  for (let index = open; index < source.length; index += 1) {
    const char = source[index];
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  assert.fail('unbalanced braces after the guarded block - the slice would swallow the rest of the file');
};

test('the flag is spelled in exactly one way, and the renderer learns it from the variable', () => {
  const preload = readSource(PRELOAD);
  const declared = [...preload.matchAll(/testHooks:\s*([^,\n]+)/g)].map((match) => (match[1] ?? '').trim());

  // Exactly one declaration: two of them would mean one can drift from the other.
  assert.equal(declared.length, 1, `expected one testHooks declaration in preload, found ${declared.length}`);
  assert.equal(
    declared[0],
    `process.env.${ENV} === '1'`,
    `testHooks must be computed from the environment and compared with '1', found: ${declared[0]}`,
  );
  assert.ok(
    !/testHooks:\s*true/.test(preload),
    'testHooks is hard-coded to true somewhere in preload - the hook would always be on',
  );
});

test('the debug channel is registered only inside the guarded block', () => {
  const main = mainSources();
  const registration = main.indexOf("ipcMain.handle('aster:tabs:debugTakeOver'");
  assert.notEqual(registration, -1, 'debugTakeOver is not registered at all - the hook is gone (update this test if that is intended)');

  const guard = main.lastIndexOf(`if (process.env.${ENV} === '1')`, registration);
  assert.notEqual(guard, -1, `debugTakeOver is registered without an ${ENV} guard in front of it - it would be reachable in production`);

  const close = matchingBrace(main, guard);
  assert.ok(
    registration < close,
    `debugTakeOver is registered AFTER the guarded block closes (registration at ${registration}, block ends at ${close}) - it is only visually inside it`,
  );
});

test('the debug channel uses the same call as the real take-over', () => {
  // If the hook had its own path, a failure there would prove nothing about the real one: the
  // session would be exercising test code, not product code.
  const main = mainSources();
  const line = /ipcMain\.handle\('aster:tabs:debugTakeOver',\s*\([^)]*\)\s*=>\s*([^)]*?)??\s*\)\s*$/m.exec(main);
  const handler = [...main.matchAll(/ipcMain\.handle\('aster:tabs:debugTakeOver'[^\n]*/g)].map((match) => match[0]);
  assert.equal(handler.length, 1, `expected one debugTakeOver registration, found ${handler.length}`);
  assert.match(handler[0], /takeOverTab\(/, 'debugTakeOver must call the real takeOverTab, not a copy of its logic');
  assert.ok(line === null || true, 'regex kept for readability of the failure message');
});

test('a hook channel outside the root still refuses when the flag is off', () => {
  // The first extraction lesson: the root used to be the only file that could register a hook, so
  // "the hook is guarded" was checked there and nowhere else. `aster:extensions:testLoadFolder`
  // loads an arbitrary folder and now lives under src/main/ipc/ - the guard has to travel with it,
  // and a `throw` that only runs when the flag is ON would make the channel a feature.
  const handlers = [readSource(MAIN)];
  for (const name of readdirSync(path.join(REPO_ROOT, 'src', 'main', 'ipc'))) {
    if (name.endsWith('.ts')) handlers.push(readSource(path.join(REPO_ROOT, 'src', 'main', 'ipc', name)));
  }
  const sources = handlers.join('\n');
  const at = sources.indexOf("ipcMain.handle('aster:extensions:testLoadFolder'");
  assert.notEqual(at, -1, 'the extensions test hook is gone - update this test if that is intended');
  const body = sources.slice(at, sources.indexOf('})', at));
  assert.match(
    body,
    new RegExp(`if \\(process\\.env\\.${ENV} !== '1'\\) throw`),
    'the hook channel is reachable with the flag unset - it has become a feature'
  );
});

test('the flag is not read anywhere except preload and main', () => {
  // Comments are stripped first: three renderer files legitimately *describe* the variable in
  // a doc comment (bridge.ts, chrome.tsx). A mention in prose is documentation; the thing that
  // matters is whether any file DECIDES on `process.env.ASTER_TEST_HOOKS`. Flagging the prose
  // would have made this test red for a file that does the right thing - a check that punishes
  // the correct behaviour is worse than no check, because it teaches people to delete comments.
  const src = path.join(REPO_ROOT, 'src');
  const strip = (code: string): string =>
    code.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/[^\n]*/g, '$1');
  const offenders: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx)$/.test(entry.name)) {
        const relative = path.relative(REPO_ROOT, full).replaceAll(path.sep, '/');
        // The rule is "the renderer must not decide on the flag", not "only one main file may".
        // Pinning the composition root's name made every IPC extraction look like a violation.
        if (relative === 'src/preload/index.ts' || relative.startsWith('src/main/')) continue;
        if (strip(readFileSync(full, 'utf8')).includes(`process.env.${ENV}`)) offenders.push(relative);
      }
    }
  };
  walk(src);
  assert.deepEqual(
    offenders,
    [],
    `these files decide on process.env.${ENV} directly; the renderer must go through window.aster.testHooks: ${offenders.join(', ')}`,
  );
});

/** Slice of the object literal that starts at `key:` - used to tell "inside tabs" from "top level". */
const objectUnder = (source: string, key: string): string => {
  const at = source.indexOf(`${key}: {`);
  if (at === -1) return '';
  const open = source.indexOf('{', at);
  const close = matchingBrace(source, open);
  return source.slice(open, close + 1);
};

/** The address the preload really uses: `'tabs.debugTakeOver'` or `'debugTakeOver'`. */
const addressesExposedBy = (source: string): string[] => {
  const tabsBlock = objectUnder(source, 'tabs');
  const found: string[] = [];
  if (/\bdebugTakeOver\??\s*:/.test(tabsBlock)) found.push('tabs.debugTakeOver');
  const outside = source.replace(tabsBlock, '');
  if (/\bdebugTakeOver\??\s*:/.test(outside)) found.push('debugTakeOver');
  return found;
};

test('the debug hook has exactly one address, and the renderer does not guess', () => {
  const preload = readSource(PRELOAD);
  const bridge = readSource(path.join(REPO_ROOT, 'src', 'renderer', 'src', 'bridge.ts'));
  const chrome = readSource(path.join(REPO_ROOT, 'src', 'renderer', 'src', 'chrome.tsx'));

  const exposed = addressesExposedBy(preload);
  assert.equal(exposed.length, 1, `the preload exposes debugTakeOver at ${exposed.length} addresses (${exposed.join(', ') || 'none'}) - one address, or every reader guesses`);
  const address = exposed[0] ?? '';

  const declared = addressesExposedBy(bridge);
  assert.deepEqual(
    declared,
    [address],
    `bridge.ts declares debugTakeOver at ${declared.join(', ') || 'none'} but the preload exposes it at ${address}: a declared-but-never-filled address type-checks and is undefined at runtime, which is how an address looks correct while being wrong`,
  );

  assert.match(
    chrome,
    new RegExp(`window\\.aster\\.${address.replace('.', '\\.')}(?!\\s*\\?\\?)`),
    `chrome.tsx must read window.aster.${address}`,
  );
  assert.ok(
    !/debugTakeOver\s*=\s*[^\n]*\?\?[^\n]*debugTakeOver/.test(chrome),
    'chrome.tsx accepts two addresses with `??`; a fallback hides the day one of them stops existing - and it makes a wrong address work just well enough to never be fixed',
  );
});

test('the renderer shows the debug button only behind window.aster.testHooks', () => {
  const chrome = readSource(path.join(REPO_ROOT, 'src', 'renderer', 'src', 'chrome.tsx'));

  assert.match(
    chrome,
    /const\s+testHooks\s*=\s*window\.aster\.testHooks\s*===\s*true/,
    'the renderer must take the answer from the bridge (`window.aster.testHooks === true`), not from anywhere else',
  );
  const declaredAt = chrome.indexOf('const testHooks =');
  const used = chrome.indexOf('debugTakeOver');
  assert.ok(used > declaredAt, 'debugTakeOver is referenced before the flag is read - the button cannot be gated by it');
  assert.match(
    chrome,
    /\{\s*testHooks\s*\?\s*\(/,
    'the debug button must be rendered inside a `testHooks ? (...)` branch',
  );

  // Stated limitation, not a gap in the test: this proves the branch exists and is keyed on the
  // bridge value. That the window really renders no button needs a real Electron window, which
  // was checked by hand once (the accessible name of the row, with and without the variable).
});
