import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

import {
  PAGE_IDENTITY_GLOBAL,
  pageIdentity,
  shouldExposePageIdentity,
} from '../src/preload/page-identity.js';

/**
 * @kind regression
 *
 * The page-side preload must stay a boundary rather than a doorway.
 *
 * The failure this guards against is silent: somebody attaches the shell preload to a page view, every
 * external site in every tab gains the browser's API, and nothing in the suite notices because no test
 * ever looks at which preload a page gets. These checks are cheap and they ask the question directly.
 */

test('an ordinary site is exposed to nothing', () => {
  for (const protocol of ['https:', 'http:', 'file:', 'data:', 'blob:', 'ftp:', '']) {
    assert.equal(shouldExposePageIdentity(protocol), false, `${protocol} must not get the identity object`);
  }
});

test('the browser\'s own pages are told they are managed', () => {
  assert.equal(shouldExposePageIdentity('aster:'), true);
  assert.equal(shouldExposePageIdentity('devtools:'), true);
});

test('the rule is an allow-list, so an unknown scheme is refused rather than permitted', () => {
  // A deny-list would answer true here, and then every scheme invented later would inherit the object.
  assert.equal(shouldExposePageIdentity('some-new-scheme:'), false);
  assert.equal(shouldExposePageIdentity('asters:'), false, 'a lookalike prefix is not the scheme');
  assert.equal(shouldExposePageIdentity('ASTER:'), false, 'protocols are lower-cased by the url parser');
});

test('the exposed object is flat, frozen and carries no capability', () => {
  const identity = pageIdentity();
  assert.deepEqual(Object.keys(identity), ['entry']);
  assert.equal(identity.entry, 'page-identity');
  assert.equal(Object.isFrozen(Object.freeze(identity)), true);
  // Nothing callable: a function here would be a channel by another name.
  for (const value of Object.values(identity)) assert.notEqual(typeof value, 'function');
});

test('the preload touches no ipc channel and no node module', () => {
  const source = readFileSync('src/preload/page-identity.ts', 'utf8');
  for (const forbidden of ['ipcRenderer', 'ipcMain', 'webFrame', "require('node:", 'from \'node:']) {
    assert.equal(source.includes(forbidden), false, `page-identity.ts must not use ${forbidden}`);
  }
});

test('there is exactly one global name, and it is the one the tests know', () => {
  const source = readFileSync('src/preload/page-identity.ts', 'utf8');
  const exposed = [...source.matchAll(/exposeInMainWorld\(([^,]+),/g)].map((match) => (match[1] ?? '').trim());
  assert.deepEqual(exposed, ['PAGE_IDENTITY_GLOBAL'], 'a second exposed global would need its own argument');
  assert.equal(PAGE_IDENTITY_GLOBAL, '__asterPage');
});

test('the bridge is reached through require in the entry, not through a global that does not exist in a sandbox', () => {
  // Regression for the defect measured on a real window: a sandboxed preload has no `contextBridge`
  // global, so a global lookup found nothing and every `aster://` page came up without the object while
  // this suite stayed green (the tests injected a fake). Reading the source is the only way to assert
  // *how* the bridge is obtained, which is precisely what was wrong.
  //
  // After A2b the acquisition moved from `page-identity.ts` to the entry `page.ts`; the assertion moved with
  // it, because it is about the file that talks to Electron, not about either slice.
  //
  // Comments are stripped first: the file's own explanation quotes the broken form, and a scan that reads
  // that quote would fail on the comment that documents the fix.
  const code = readFileSync('src/preload/page.ts', 'utf8')
    .split('\n')
    .filter((line) => {
      const trimmed = line.trimStart();
      return !trimmed.startsWith('//') && !trimmed.startsWith('*') && !trimmed.startsWith('/*');
    })
    .join('\n');
  assert.match(code, /require\('electron'\)/, 'a sandboxed preload must require the bridge');
  assert.equal(
    /globalThis[^\n]*contextBridge/.test(code),
    false,
    'a global lookup type-checks and is undefined at runtime in a sandbox',
  );
  // And the slices do not reach for Electron themselves: one place knows how.
  for (const slice of ['src/preload/page-identity.ts', 'src/preload/page-selection.ts']) {
    assert.equal(readFileSync(slice, 'utf8').includes("require('electron')"), false, `${slice} must stay free of Electron`);
  }
});

test('the shell preload and the page preload are different files', () => {
  // If these ever became the same path, every argument above would be about the wrong file.
  const shell = readFileSync('src/preload/index.ts', 'utf8');
  assert.ok(shell.length > 2000, 'the shell preload is expected to be large; reading the wrong file?');
  assert.equal(shell.includes('shouldExposePageIdentity'), false);
});
