/**
 * @kind behavior
 *
 * A launch's command line is the only way a link from another app gets in on Windows. The parser has
 * to separate addresses from Chromium's own switches and from the app path Electron adds in
 * development; getting that wrong opens a page named `--inspect` or the install folder.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path, { join } from 'node:path'
import test from 'node:test'

import { appArguments, classifyPath, launchTargets } from '../src/main/launch-targets.js'

const win = path.win32
const isFile = (file: string): boolean => file === 'C:\\src\\aster\\page.html'
const cwd = 'C:\\src\\aster'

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
  const targets = launchTargets(['C:\\src\\aster\\page.html'], cwd, isFile, win)
  assert.equal(targets.length, 1)
  assert.match(targets[0] ?? '', /^file:\/\/\/C:\/src\/aster\/page\.html$/i)
})

test('a relative path resolves from the launching shell, not the app folder', () => {
  const targets = launchTargets(['page.html'], 'C:\\src\\aster', (file) => file === 'C:\\src\\aster\\page.html', win)
  assert.equal(targets.length, 1)
  assert.match(targets[0] ?? '', /page\.html$/i)
})

test('a path that does not exist is not opened', () => {
  assert.deepEqual(launchTargets(['C:\\src\\aster\\missing.html'], cwd, () => false, win), [])
})

test('development skips the executable and the app path; packaged skips only the executable', () => {
  assert.deepEqual(appArguments(['electron.exe', 'C:\\src\\aster', 'https://a.test/'], true), ['https://a.test/'])
  assert.deepEqual(appArguments(['aster.exe', 'https://a.test/'], false), ['https://a.test/'])
})

test('switches Electron injected before the app path do not leave the app path behind', () => {
  // The real shape the runner sees on second-instance, measured 2026-12-09: Electron puts its own
  // switches before the app path, so a fixed offset leaves `.` in the list and it resolves to the
  // install folder. Only the address survives.
  const real = [
    'D:\work\aster\node_modules\electron\dist\electron.exe',
    '--allow-file-access-from-files',
    '--bypasscsp-schemes=crx',
    '--secure-schemes=aster,aster-favicon',
    '--fetch-schemes=aster,aster-favicon',
    '.',
    'https://example.com'
  ]
  assert.deepEqual(appArguments(real, true), ['https://example.com'])
  // And the whole pipeline: with a file-only answer, the URL is the only target.
  assert.deepEqual(launchTargets(appArguments(real, true), cwd, isFile, win), ['https://example.com'])
})

test('an app path with no target asks for nothing to be opened', () => {
  assert.deepEqual(appArguments(['electron.exe', '--inspect=9229', '.'], true), [])
  assert.deepEqual(launchTargets(appArguments(['electron.exe', '--inspect=9229', '.'], true), cwd, isFile, win), [])
  assert.deepEqual(appArguments(['aster.exe', '--no-sandbox'], false), [])
})

test('after -- a path that starts with a dash is a file name, not a switch', () => {
  assert.deepEqual(appArguments(['electron.exe', '.', '--', '--weird.html'], true), ['--weird.html'])
})

test('a directory is not a page: only regular files are opened', () => {
  assert.equal(classifyPath(process.cwd()), 'directory')
  assert.equal(classifyPath(path.join(process.cwd(), 'tests', 'launch-targets.test.ts')), 'file')
  assert.equal(classifyPath(path.join(process.cwd(), 'tests', 'no-such-file.txt')), 'missing')

  const filesOnly = (file: string): boolean => classifyPath(file) === 'file'
  assert.deepEqual(launchTargets(['.'], cwd, filesOnly, win), [], 'a directory argument opens nothing')
  const fileTargets = launchTargets(['tests/launch-targets.test.ts'], process.cwd(), filesOnly, path)
  assert.equal(fileTargets.length, 1, 'a real file is still opened')
  assert.match(fileTargets[0] ?? '', /^file:\/\/\/.*tests\/launch-targets\.test\.ts$/i)
})

test('the launcher call sites ask whether the path is a file, not whether it exists', () => {
  const main = readFileSync(path.join(process.env.ASTER_REPO_ROOT ?? join(__dirname, '..'), 'src', 'main', 'index.ts'), 'utf8')
  assert.match(main, /classifyPath\(candidate\)/, 'the launcher no longer checks what the path is')
  assert.match(main, /if \(kind === 'directory'\) console\.warn/, 'an ignored directory is silent')
  assert.doesNotMatch(
    main,
    /launchTargets\([\s\S]{0,200}?existsSync\s*\)/,
    'a launch site still asks existsSync, which is true for directories'
  )
})
