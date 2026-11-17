/**
 * @kind detection
 *
 * The version comparison behind "check for updates".
 *
 * This is the one place where being subtly wrong is invisible: a string compare says 1.10.0 < 1.9.0, so
 * the release would be ignored and the settings page would keep saying "already latest" forever. The
 * tests carry that case by name, along with the feed shapes and the offline answer.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { compareVersions, describeVerdict, parseFeed, parseVersion, verdictFor } from '../src/main/update.js'

test('a version parses to numbers, with or without a leading v', () => {
  assert.deepEqual(parseVersion('1.2.3'), [1, 2, 3])
  assert.deepEqual(parseVersion('v1.2.3'), [1, 2, 3])
  assert.deepEqual(parseVersion('0.20.0'), [0, 20, 0])
  assert.deepEqual(parseVersion('1.2.3-beta.1'), [1, 2, 3])
  assert.deepEqual(parseVersion('1.2.3+build.9'), [1, 2, 3])
})

test('a version that is not numbers is null, not zero', () => {
  for (const value of ['', 'latest', 'v1.x', '1.2.3.rc1']) {
    assert.equal(parseVersion(value), null, `parsed ${value} as a version`)
  }
})

test('1.10.0 is newer than 1.9.0, which is the whole reason this file exists', () => {
  // A string compare gets this backwards and nobody notices until a release is silently ignored.
  assert.equal(compareVersions('1.10.0', '1.9.0'), 1)
  assert.equal(compareVersions('1.9.0', '1.10.0'), -1)
  assert.equal(compareVersions('0.9.0', '0.10.0'), -1)
})

test('trailing zeros do not make a different version', () => {
  assert.equal(compareVersions('1.2', '1.2.0'), 0)
  assert.equal(compareVersions('v1.2.0', '1.2'), 0)
})

test('an unparseable side is null rather than a verdict', () => {
  assert.equal(compareVersions('latest', '1.0.0'), null)
  assert.equal(compareVersions('1.0.0', 'latest'), null)
})

test('both feed shapes are read', () => {
  const github = parseFeed({ tag_name: 'v0.21.0', html_url: 'https://example.test/rel', body: 'notes here' })
  assert.deepEqual(github.feed, { version: 'v0.21.0', url: 'https://example.test/rel', notes: 'notes here' })

  const own = parseFeed({ version: '0.21.0', url: 'https://example.test/dl', notes: 'x' })
  assert.deepEqual(own.feed, { version: '0.21.0', url: 'https://example.test/dl', notes: 'x' })
})

test('a feed with no version says so, and a feed with no link is still usable', () => {
  assert.match(parseFeed({ url: 'https://example.test' }).reason ?? '', /没有版本号/)
  assert.match(parseFeed({ version: 'nope' }).reason ?? '', /看不懂的版本号/)
  const noLink = parseFeed({ version: '1.0.0' })
  assert.equal(noLink.feed?.url, '')
})

test('the verdict is about the feed against this install', () => {
  assert.equal(verdictFor('0.20.0', { version: '0.21.0' }).kind, 'newer')
  assert.equal(verdictFor('0.21.0', { version: '0.21.0' }).kind, 'same')
  assert.equal(verdictFor('0.22.0', { version: '0.21.0' }).kind, 'older')
  assert.equal(verdictFor('0.20.0', {}).kind, 'unknown')
})

test('every verdict has a sentence a person can act on', () => {
  const newer = describeVerdict('0.20.0', verdictFor('0.20.0', { version: '0.21.0', url: 'https://x.test' }))
  assert.match(newer, /0\.21\.0/)
  assert.match(newer, /手动/, 'the sentence does not say the install is manual')

  const newerNoLink = describeVerdict('0.20.0', verdictFor('0.20.0', { version: '0.21.0' }))
  assert.match(newerNoLink, /没有给下载地址/)

  assert.match(describeVerdict('0.20.0', verdictFor('0.20.0', { version: '0.20.0' })), /最新/)
  assert.match(describeVerdict('0.22.0', verdictFor('0.22.0', { version: '0.21.0' })), /指错/)
  assert.match(describeVerdict('0.20.0', verdictFor('0.20.0', null)), /没查成/)
})
