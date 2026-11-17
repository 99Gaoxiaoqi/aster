/**
 * @kind regression
 *
 * A learned search template is a fact about somebody else's page, and the failures here all end in the same
 * place: a search that goes to a url that cannot answer it.
 *
 *   A template without the placeholder. `{searchTerms}` is what makes it a template; without it every search
 *   sends the same request and returns the same page.
 *   A non-http scheme. `javascript:` in a stored url is a request this browser would happily make.
 *   A host key with a port or a path. `example.com:8080` and `example.com` are different servers.
 *   An entry that no longer parses. Dropping it costs one search; keeping it costs every search on that site.
 *
 * The store also has to survive being hand-edited, which is why validation happens on read rather than only on
 * write: the file is in `%APPDATA%`, and people open those.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { SiteSearchStore, hostKey, sanitizeSearchState, validateStoredSearch } from '../src/main/site-search-store.js'

const good = {
  url: 'https://example.com/search?q={searchTerms}',
  param: 'q',
  source: 'form' as const,
  learnedAt: '2026-11-17T00:00:00.000Z'
}

test('a valid template is accepted exactly', () => {
  assert.deepEqual(validateStoredSearch(good), good)
})

test('a url without the placeholder is refused, because it would search the same page forever', () => {
  assert.equal(validateStoredSearch({ ...good, url: 'https://example.com/search' }), null)
})

test('a non-http scheme is refused', () => {
  assert.equal(validateStoredSearch({ ...good, url: 'javascript:alert({searchTerms})' }), null)
  assert.equal(validateStoredSearch({ ...good, url: 'file:///c:/{searchTerms}' }), null)
})

test('a missing param or an unknown source is refused with no guessing', () => {
  assert.equal(validateStoredSearch({ ...good, param: '   ' }), null)
  assert.equal(validateStoredSearch({ ...good, source: 'guess' }), null)
})

test('an unreadable date is kept as unknown rather than dropping a usable template', () => {
  assert.deepEqual(validateStoredSearch({ ...good, learnedAt: 42 }), { ...good, learnedAt: '' })
})

test('the host key is the hostname only: no port, no path, lower case', () => {
  assert.equal(hostKey('https://WWW.Example.com:8443/a/b?c=1'), 'www.example.com')
  assert.equal(hostKey('not a url'), '')
  // Two hosts that differ only by `www` are two keys: their search forms can differ, and folding them would
  // put one site's param on the other's url.
  assert.notEqual(hostKey('https://example.com/'), hostKey('https://www.example.com/'))
})

test('sanitising a hand-edited file keeps the good entries and counts the rest', () => {
  const { state, dropped } = sanitizeSearchState({
    sites: {
      'example.com': good,
      'BROKEN.com': { url: 'https://broken.com/', param: 'q', source: 'form' },
      '': good
    }
  })
  assert.deepEqual(Object.keys(state.sites), ['example.com'])
  assert.equal(dropped, 2)
})

test('the store reads, remembers, lists and forgets, and survives a corrupt file', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aster-site-search-'))
  const file = path.join(dir, 'site-search.json')
  try {
    const store = new SiteSearchStore(file)
    assert.deepEqual(store.all(), [])
    assert.equal(store.get('https://example.com/'), null)

    assert.deepEqual(store.remember('https://example.com/page', good), { ok: true, host: 'example.com' })
    assert.equal(store.get('https://example.com/other')?.param, 'q')
    assert.equal(store.all().length, 1)

    // A template that cannot work is refused and nothing is written.
    assert.equal(store.remember('https://other.com/', { ...good, url: 'https://other.com/x' }).ok, false)
    assert.equal(store.get('https://other.com/'), null)

    assert.equal(store.forget('example.com'), true)
    assert.equal(store.forget('example.com'), false)
    assert.deepEqual(store.all(), [])

    // Hand-edited and wrong: the read keeps what is usable and says how many it dropped.
    writeFileSync(file, JSON.stringify({ sites: { 'kept.com': good, 'bad.com': { url: 'nope' } } }), 'utf8')
    const reopened = new SiteSearchStore(file)
    assert.equal(reopened.all().length, 1)
    assert.equal(reopened.dropped(), 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
