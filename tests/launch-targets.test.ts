/**
 * @kind behavior
 *
 * A launch's command line is the only way a link from another app gets in on Windows. The parser has
 * to separate addresses from Chromium's own switches and from the app path Electron adds in
 * development; getting that wrong opens a page named `--inspect` or the install folder.
 */
import assert from 'node:assert/strict'
import path from 'node:path'
import test from 'node:test'

import { appArguments, launchTargets } from '../src/main/launch-targets.js'

const win = path.win32
const isFile = (file: string): boolean => file === 'D:\\work\\aster\\page.html'
const cwd = 'D:\\work\\aster'

test('http, https and file addresses pass through in order', () => {
  const targets = launchTargets(
    ['https://a.test/', '--inspect=9229', 'file:///D:/b.test/', 'http://c.test/'],
    cwd,
    isFile,
    win
  )
  assert.deepEqual(targets, ['https://a.test/', 'file:///D:/b.test/', 'http://c.test/'])
})

test('a switch is not a page, and -- makes the rest literal', () => {
  assert.deepEqual(launchTargets(['--inspect', '--no-sandbox'], cwd, isFile, win), [])
  assert.deepEqual(
    launchTargets(['--', '--inspect'], cwd, isFile, win),
    [],
    'a literal switch is still not an address or an existing file'
  )
  assert.deepEqual(launchTargets(['--', 'http://a.test/'], cwd, isFile, win), ['http://a.test/'])
})

test('an absolute Windows path that exists becomes a file URL', () => {
  const targets = launchTargets(['D:\\work\\aster\\page.html'], cwd, isFile, win)
  assert.equal(targets.length, 1)
  assert.match(targets[0] ?? '', /^file:\/\/\/D:\/work\/aster\/page\.html$/i)
})

test('a relative path resolves from the launching shell, not the app folder', () => {
  const targets = launchTargets(['page.html'], 'D:\\work\\aster', (file) => file === 'D:\\work\\aster\\page.html', win)
  assert.equal(targets.length, 1)
  assert.match(targets[0] ?? '', /page\.html$/i)
})

test('a path that does not exist is not opened', () => {
  assert.deepEqual(launchTargets(['D:\\work\\aster\\missing.html'], cwd, () => false, win), [])
})

test('development skips the executable and the app path; packaged skips only the executable', () => {
  assert.deepEqual(appArguments(['electron.exe', 'D:\\work\\aster', 'https://a.test/'], true), ['https://a.test/'])
  assert.deepEqual(appArguments(['aster.exe', 'https://a.test/'], false), ['https://a.test/'])
})
