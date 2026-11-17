/**
 * @kind regression
 *
 * "Is Aster the default browser?" has two wrong answers that look calm: yes when the user picked another
 * browser (every link then opens somewhere else), and no when Aster already is the default (the app nags
 * about something done). Both are quiet, so every case here is checked from both sides - the answer that
 * must be given, and the neighbour that must not be swept into it.
 *
 * The registry text is written out as Windows prints it, CRLF and all, because that text is the actual
 * interface: a reader that only handles what `reg query` printed on the developer's machine reports
 * "unknown" on a machine with different padding, and "unknown" is the answer that makes the app ask
 * forever.
 *
 * Not covered: the `reg query` call itself, the UserChoice hash, and opening Settings › Default apps.
 * None of those is decidable without Windows.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  URL_ASSOCIATION_ROOT,
  isDefaultBrowser,
  parseUserChoice,
  userChoiceKeys
} from '../src/main/default-browser.js'

const OUR_PROG_ID = 'AsterHTML'

/** What `reg query ... /v ProgId` prints on the machine Aster is installed on, verbatim. */
const OUR_CHOICE = [
  '',
  'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\UrlAssociations\\https\\UserChoice',
  '    ProgId    REG_SZ    AsterHTML',
  ''
].join('\r\n')

const CHROME_CHOICE = OUR_CHOICE.replace('AsterHTML', 'ChromeHTML')

test('the association naming our prog id is a yes', () => {
  assert.equal(isDefaultBrowser(OUR_PROG_ID, 'AsterHTML'), 'yes')
})

test('another browser is a no, and it is a real no rather than an unknown', () => {
  assert.equal(isDefaultBrowser(OUR_PROG_ID, 'ChromeHTML'), 'no')
  assert.equal(isDefaultBrowser(OUR_PROG_ID, 'MSEdgeHTM'), 'no')
})

test('prog ids compare without case, because windows compares them without case', () => {
  assert.equal(isDefaultBrowser(OUR_PROG_ID, 'asterhtml'), 'yes')
  assert.equal(isDefaultBrowser('asterhtml', 'AsterHTML'), 'yes')
  // Case folding must not turn a different browser into ours.
  assert.equal(isDefaultBrowser(OUR_PROG_ID, 'chromehtml'), 'no')
})

test('a value that could not be read is unknown, never "not default"', () => {
  // This is the case a naive implementation answers `false` to: the question was not answered, and a
  // false here becomes an app that keeps asking the user to do what they may already have done.
  assert.equal(isDefaultBrowser(OUR_PROG_ID, null), 'unknown')
  assert.equal(isDefaultBrowser(OUR_PROG_ID, ''), 'unknown')
  assert.equal(isDefaultBrowser(OUR_PROG_ID, '   '), 'unknown')
})

test('an app that does not know its own prog id cannot claim an answer', () => {
  assert.equal(isDefaultBrowser('', 'AsterHTML'), 'unknown')
  assert.equal(isDefaultBrowser('   ', 'AsterHTML'), 'unknown')
})

test('reg query output is read, whatever the padding and line endings', () => {
  assert.equal(parseUserChoice(OUR_CHOICE), 'AsterHTML')
  // Tabs, no blank line, no trailing newline: the same answer, differently spaced.
  assert.equal(parseUserChoice('\tProgId\tREG_SZ\tAsterHTML'), 'AsterHTML')
  // Extra blank lines at both ends are noise, not a missing value.
  assert.equal(parseUserChoice('\r\n\r\nHKEY_CURRENT_USER\\...\\UserChoice\r\n\r\n    ProgId    REG_SZ    ChromeHTML\r\n\r\n\r\n'), 'ChromeHTML')
})

test('the value name and type are matched without case', () => {
  assert.equal(parseUserChoice('    progid    reg_sz    AsterHTML'), 'AsterHTML')
})

test('a prog id whose characters come back unchanged, not squashed', () => {
  assert.equal(parseUserChoice('    ProgId    REG_SZ    Aster.HTML.1'), 'Aster.HTML.1')
  assert.equal(parseUserChoice('    ProgId    REG_SZ    AsterHTML    '), 'AsterHTML')
})

test('other values in the same key do not get read as the prog id', () => {
  const both = [
    '',
    'HKEY_CURRENT_USER\\...\\UserChoice',
    '    Hash    REG_SZ    kZ9x1Q',
    '    ProgId    REG_SZ    AsterHTML',
    ''
  ].join('\r\n')
  assert.equal(parseUserChoice(both), 'AsterHTML')
})

test('output that carries no prog id is null rather than an empty string', () => {
  const malformed = [
    // What Windows prints on stderr when the key is gone. The caller may hand us combined output.
    'ERROR: The system was unable to find the specified registry key or value.',
    // The key header alone: the key exists, the value does not.
    'HKEY_CURRENT_USER\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\UrlAssociations\\https\\UserChoice',
    // Present but empty, and a type that is not the one we asked for.
    '    ProgId    REG_SZ    ',
    '    ProgId    REG_DWORD    0x1',
    '',
    '   '
  ]
  for (const output of malformed) {
    assert.equal(parseUserChoice(output), null, `read: ${JSON.stringify(output)}`)
  }
})

test('the newer windows 11 key is read first, and the older one is still read', () => {
  const https = userChoiceKeys('https')
  assert.deepEqual(https, [
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\UrlAssociations\\https\\UserChoiceLatest',
    'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Explorer\\UrlAssociations\\https\\UserChoice'
  ])
  // Both live under the one root, and http is a different association from https.
  for (const key of https) assert.ok(key.startsWith(URL_ASSOCIATION_ROOT + '\\'))
  assert.deepEqual(userChoiceKeys('http'), [https[0]?.replace('\\https\\', '\\http\\'), https[1]?.replace('\\https\\', '\\http\\')])
  assert.deepEqual(userChoiceKeys(), https)
})

test('reading and judging compose: the same output answers yes, no, and unknown as it should', () => {
  assert.equal(isDefaultBrowser(OUR_PROG_ID, parseUserChoice(OUR_CHOICE)), 'yes')
  assert.equal(isDefaultBrowser(OUR_PROG_ID, parseUserChoice(CHROME_CHOICE)), 'no')
  assert.equal(isDefaultBrowser(OUR_PROG_ID, parseUserChoice('ERROR: not found')), 'unknown')
})
