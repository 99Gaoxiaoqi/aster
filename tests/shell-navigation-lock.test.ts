import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

import {
  decideShellNavigation,
  type ShellNavigationLock
} from '../src/main/window/create.js'

/**
 * @kind regression
 *
 * The shell window carries the privileged preload. These are the URL decisions the navigation lock
 * enforces: only the renderer document this window kind was created for is allowed; http(s) links
 * leave for a tab; every other document is refused.
 */

const prod = (file: string, kind: ShellNavigationLock['kind'] = 'regular'): ShellNavigationLock => ({
  kind,
  renderer: file,
  littleRenderer: path.join(path.dirname(file), 'little.html')
})

const fileUrl = (file: string): string => pathToFileURL(path.resolve(file)).href

test('the production renderer document of the window kind is allowed', () => {
  const renderer = 'D:/work/aster/out/renderer/index.html'
  const little = 'D:/work/aster/out/renderer/little.html'
  const rendererUrl = fileUrl(renderer)

  assert.equal(decideShellNavigation(prod(renderer, 'regular'), rendererUrl), 'allow')
  assert.equal(decideShellNavigation(prod(renderer, 'private'), rendererUrl), 'allow')
  assert.equal(decideShellNavigation(prod(renderer, 'little'), fileUrl(little)), 'allow')
  assert.equal(decideShellNavigation(prod(renderer, 'little'), rendererUrl), 'deny')
  assert.equal(decideShellNavigation(prod(renderer, 'regular'), fileUrl(little)), 'deny')
})

test('the own document stays allowed with a fresh query or fragment and a folded drive letter', () => {
  const renderer = 'D:/work/aster/out/renderer/index.html'
  const query = `${fileUrl(renderer)}?view=settings#general`
  assert.equal(decideShellNavigation(prod(renderer), query), 'allow')
  if (process.platform === 'win32') {
    assert.equal(decideShellNavigation(prod(renderer), fileUrl(renderer).replace('/D:', '/d:')), 'allow')
  }
})

test('another file URL or a non-local file URL is refused', () => {
  const renderer = 'D:/work/aster/out/renderer/index.html'
  const lock = prod(renderer)
  assert.equal(decideShellNavigation(lock, fileUrl('D:/work/aster/out/renderer/other.html')), 'deny')
  assert.equal(decideShellNavigation(lock, fileUrl('D:/work/aster/index.html')), 'deny')
  assert.equal(decideShellNavigation(lock, 'file://server/share/index.html'), 'deny')
})

test('http and https links are external in production, not allowed', () => {
  const renderer = 'D:/work/aster/out/renderer/index.html'
  assert.equal(decideShellNavigation(prod(renderer), 'https://example.com/'), 'external')
  assert.equal(decideShellNavigation(prod(renderer), 'http://example.com/a?b=1'), 'external')
})

test('in dev only the dev server origin is allowed, and other origins are external', () => {
  const lock: ShellNavigationLock = {
    kind: 'regular',
    renderer: 'D:/work/aster/out/renderer/index.html',
    littleRenderer: 'D:/work/aster/out/renderer/little.html',
    devUrl: 'http://localhost:5173/'
  }
  assert.equal(decideShellNavigation(lock, 'http://localhost:5173/'), 'allow')
  assert.equal(decideShellNavigation(lock, 'http://localhost:5173/little.html?x=1'), 'allow')
  assert.equal(decideShellNavigation(lock, 'http://localhost:5174/'), 'external')
  assert.equal(decideShellNavigation(lock, 'https://example.com/'), 'external')
})

test('about:, data:, javascript:, chrome: and malformed URLs are refused', () => {
  const lock = prod('D:/work/aster/out/renderer/index.html')
  for (const url of [
    'about:blank',
    'data:text/html,<h1>hi</h1>',
    'javascript:alert(1)',
    'chrome://settings',
    'blob:https://example.com/x',
    'not a url',
    ''
  ]) {
    assert.equal(decideShellNavigation(lock, url), 'deny', `${url} must be denied`)
  }
})
