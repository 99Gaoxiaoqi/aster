/**
 * @kind regression
 *
 * The translation mechanism. The cases that matter are the failures: a key that does not exist, a string
 * that exists in one language only, a parameter the caller forgot. Each of those renders something on
 * screen, and the only question worth testing is whether what renders is *recognisably wrong*.
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { bodyOf } from './support/source-window.js'

import {
  MISSING_MARKER,
  auditCatalogs,
  interpolate,
  missingText,
  placeholdersOf,
  resolveLanguage,
  translate,
  translatorFor,
  type Catalog
} from '../src/renderer/src/i18n.js'

const zh: Catalog = { 'a.one': '第一', 'a.two': '第二 {n} 项', 'a.blank': '   ' }
const en: Catalog = { 'a.one': 'first', 'a.two': '{n} items', 'a.blank': '   ' }

test('a present key renders its translation', () => {
  assert.equal(translate(zh, 'a.one'), '第一')
  assert.equal(translate(en, 'a.one'), 'first')
})

test('a missing key renders a marker, never the key itself', () => {
  // Showing `settings.title` reads like an unfinished app; showing the marker reads like a bug, which it is.
  const out = translate(zh, 'nope.absent')
  assert.equal(out, missingText('nope.absent'))
  assert.ok(out.startsWith(MISSING_MARKER))
  assert.notEqual(out, 'nope.absent', 'the bare key is indistinguishable from a really short translation')
})

test('a key that exists but is blank is treated as missing', () => {
  assert.equal(translate(zh, 'a.blank'), missingText('a.blank'), 'a blank string renders as nothing, silently')
})

test('parameters are substituted, and a forgotten parameter stays visible', () => {
  assert.equal(translate(zh, 'a.two', { n: 3 }), '第二 3 项')
  assert.equal(translate(en, 'a.two', { n: 3 }), '3 items')
  // A missing parameter must not become "undefined" or an empty gap: both read as data.
  assert.equal(translate(zh, 'a.two', {}), '第二 {n} 项')
  assert.equal(translate(zh, 'a.two'), '第二 {n} 项')
})

test('a value supplied for a parameter that is not in the template changes nothing', () => {
  assert.equal(interpolate('no placeholders', { n: 1 }), 'no placeholders')
})

test('the same parameter used twice is replaced both times', () => {
  assert.equal(interpolate('{n} of {n}', { n: 2 }), '2 of 2')
})

test('a translator bound to one catalog does not fall back to another language', () => {
  const t = translatorFor(en)
  assert.equal(t('a.one'), 'first')
  assert.equal(t('a.two', { n: 1 }), '1 items')
})

test('system language follows the locale, and an unreadable locale falls back to Chinese', () => {
  assert.equal(resolveLanguage('system', 'en-US'), 'en')
  assert.equal(resolveLanguage('system', 'zh-Hans-CN'), 'zh-CN')
  assert.equal(resolveLanguage('system', 'zh_CN.UTF-8'), 'zh-CN')
  // The app's own copy was written in Chinese first, so that is the language guaranteed to be complete.
  assert.equal(resolveLanguage('system', ''), 'zh-CN')
  assert.equal(resolveLanguage('system', 'fr-FR'), 'zh-CN')
})

test('an explicit choice beats the system locale', () => {
  assert.equal(resolveLanguage('en', 'zh-CN'), 'en')
  assert.equal(resolveLanguage('zh-CN', 'en-US'), 'zh-CN')
})

test('the audit names which language is missing a key, in both directions', () => {
  const audit = auditCatalogs({ 'k.a': 'a' }, { 'k.b': 'b' })
  assert.deepEqual(audit.missing, [
    { key: 'k.a', absentIn: 'en' },
    { key: 'k.b', absentIn: 'zh-CN' }
  ])
})

test('the audit reports blanks, because a blank is a missing key that looks intentional', () => {
  const audit = auditCatalogs(zh, en)
  assert.deepEqual(audit.blank.sort(), ['en:a.blank', 'zh-CN:a.blank'])
})

test('the audit can report keys nobody asks for, when the caller knows which keys are used', () => {
  const audit = auditCatalogs(zh, en, ['a.one'])
  assert.deepEqual(audit.unused.sort(), ['a.blank', 'a.two'])
})

test('two languages must agree about placeholders, or one of them renders a parameter as text', () => {
  assert.deepEqual(placeholdersOf('{n} of {total}'), ['n', 'total'])
  // The fixtures above agree, which is the healthy case; this pair is what the audit has to catch.
  assert.notDeepEqual(placeholdersOf('{n} items'), placeholdersOf('{count} items'))
  assert.deepEqual(placeholdersOf(zh['a.two'] ?? ''), placeholdersOf(en['a.two'] ?? ''))
  assert.deepEqual(placeholdersOf('no params'), [])
})

/**
 * `useLanguage()` and `t()` must answer for the same language.
 *
 * #15's original defect was a window that was English everywhere except the menus, which stayed Chinese. Two
 * readers of "what language is this window in" that can disagree reproduce exactly that, and in the harder
 * direction: a menu in English while every catalog string around it is Chinese. So the hook that hands the
 * action table its language is written in terms of the same snapshot `useTranslate` reads - this test pins
 * that, by reading the source of both.
 */
test('the language hook and the translator read the same snapshot', () => {
  const source = readFileSync(path.join(process.env.ASTER_REPO_ROOT ?? '', 'src/renderer/src/use-i18n.ts'), 'utf8')
  const languageHook = bodyOf(source, 'export const useLanguage = (): Language =>', 20)
  assert.match(languageHook, /languageSnapshot/, 'useLanguage does not read the one language snapshot')
  const translator = bodyOf(
    source,
    'export const useTranslate = (): ((key: string, params?: Record<string, string | number>) => string) => {',
    40
  )
  assert.match(translator, /const language = useLanguage\(\)/, 'useTranslate computes its own language again')
  assert.doesNotMatch(translator, /resolveLanguage\(/, 'useTranslate resolves the language a second time')
})

/**
 * A language write has to publish itself.
 *
 * The setting is one process-wide value, and three surfaces draw strings from it: the shell, the Little
 * Window, and the native application menu (which is built from a template, once, with the language of that
 * moment). A handler that only writes the file and answers leaves the second and third in the old language
 * until something unrelated rebuilds them - measured as "switching to en needs a reload before the menus
 * follow", which is the same half-translated shape #15 was opened for.
 *
 * Read from the source, because the handler is a registration and the window is not a function: it lives
 * in the composition root or in a family under `src/main/ipc/` (#92), and its body is bounded by the next
 * `ipcMain.handle(` rather than by an indentation, which moves with the file.
 */
test('writing the language publishes it to every window and rebuilds the native menu', () => {
  const handlers = [readFileSync(path.join(process.env.ASTER_REPO_ROOT ?? '', 'src/main/index.ts'), 'utf8')]
  for (const name of readdirSync(path.join(process.env.ASTER_REPO_ROOT ?? '', 'src/main/ipc'))) {
    if (name.endsWith('.ts')) {
      handlers.push(readFileSync(path.join(process.env.ASTER_REPO_ROOT ?? '', 'src/main/ipc', name), 'utf8'))
    }
  }
  const source = handlers.join('\n')
  const at = source.indexOf("ipcMain.handle('aster:settings:language'")
  assert.ok(at >= 0, 'the language handler is gone from main')
  const nextHandler = source.indexOf('\nipcMain.handle(', at)
  const end = nextHandler === -1 ? source.length : nextHandler
  const handler = source.slice(at, end)
  assert.ok(handler.length >= 300, `the handler came out ${handler.length} chars: that is not its body`)
  assert.match(handler, /written !== previous/, 'the handler publishes unconditionally, or compares nothing')
  assert.match(handler, /broadcast\(\{ type: 'settings'/, 'other windows never hear that the language changed')
  assert.match(handler, /appMenu\.install\(\)/, 'the native application menu keeps the language it was built in')
})

/**
 * The Little Window is drawn by a second renderer entry, and it has its own `setLanguageSetting` to call:
 * nothing else runs on that page. It was never reading the setting, so it stayed in the default language
 * while the shell followed the reader's choice.
 */
test('the Little Window reads the chosen language at mount, and follows later changes', () => {
  const source = readFileSync(path.join(process.env.ASTER_REPO_ROOT ?? '', 'src/renderer/src/little.tsx'), 'utf8')
  // The whole file, on purpose: `little.tsx` is about a hundred lines, so any window here could only look at
  // the wrong text - and a clamped one (`Math.max(0, at - n)`) silently grows to the file start, which is the
  // shape that lets a `match` pass for a reason the test never claims. Nothing below needs a boundary.
  assert.match(source, /window\.aster\.settings\s*\.get\(\)/, 'the Little Window never reads the setting at mount')
  assert.match(source, /setLanguageSetting\(settings\.language/, 'the setting is read but never applied')
  assert.match(source, /event\.type === 'settings'/, 'the Little Window ignores later language changes')
  assert.match(
    source,
    /setLanguageSetting\(event\.settings\.language/,
    'a settings event arrives and is not applied'
  )
})
