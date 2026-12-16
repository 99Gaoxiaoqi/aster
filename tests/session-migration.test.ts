/**
 * Stage 2 of the session split: copy the old default-session cookies into the persisted web partition,
 * record one marker, and make the copy idempotent. These tests use fake sessions and a temporary
 * marker folder; the real-window proof lives in the verification backlog.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import type { CookiesSetDetails } from 'electron'

import {
  cookieSetDetails,
  migrateSessionCookies,
  openWebSession,
  planPartitions,
  readSessionMigrationMarker,
  readSessionMigrationNotice,
  type MigrationSession
} from '../src/main/session-partition'

const now = Date.UTC(2026, 11, 16, 8, 0, 0)
const nowSeconds = Math.floor(now / 1000)

function fakeSession(initial: unknown[] = []) {
  const listed = [...initial]
  const setCalls: CookiesSetDetails[] = []
  let getCalls = 0
  let flushCalls = 0
  let failOn: ((details: CookiesSetDetails) => boolean) | null = null
  const session: MigrationSession = {
    cookies: {
      get: async () => {
        getCalls += 1
        return listed
      },
      set: async (details) => {
        setCalls.push(details)
        if (failOn?.(details) === true) throw new Error('refused')
      },
      flushStore: async () => {
        flushCalls += 1
      }
    }
  }
  return {
    session,
    listed,
    setCalls,
    get calls() {
      return getCalls
    },
    get flushes() {
      return flushCalls
    },
    failWhen(predicate: ((details: CookiesSetDetails) => boolean) | null) {
      failOn = predicate
    }
  }
}

function tempMarker(): { root: string; marker: string } {
  const root = mkdtempSync(path.join(os.tmpdir(), 'aster-session-migration-'))
  return { root, marker: path.join(root, 'session-migration.json') }
}

const sourceCookies = [
  {
    name: 'sid',
    value: 'secret',
    domain: 'example.com',
    path: '/',
    hostOnly: true,
    secure: true,
    httpOnly: true,
    sameSite: 'lax',
    expirationDate: nowSeconds + 3600
  },
  {
    name: 'theme',
    value: 'dark',
    domain: '.example.com',
    path: '/app',
    hostOnly: false,
    secure: false,
    sameSite: 'strict'
  },
  {
    name: 'expired',
    value: 'old',
    domain: 'example.com',
    path: '/',
    expirationDate: nowSeconds - 1
  }
]

test('cookie set details preserve the value, scheme, scope and expiry', () => {
  const hostOnly = cookieSetDetails({
    name: 'sid',
    value: 'secret',
    domain: 'example.com',
    path: '/login',
    hostOnly: true,
    secure: true,
    httpOnly: true,
    expirationDate: nowSeconds + 3600,
    sameSite: 'lax'
  })
  assert.ok(hostOnly !== null)
  assert.equal(hostOnly.url, 'https://example.com/login')
  assert.equal(hostOnly.domain, undefined, 'a host-only cookie must not be widened to a domain')
  assert.equal(hostOnly.value, 'secret')
  assert.equal(hostOnly.sameSite, 'lax')
  assert.equal(hostOnly.expirationDate, nowSeconds + 3600)
  const domain = cookieSetDetails({ name: 'theme', value: 'dark', domain: '.example.com', hostOnly: false })
  assert.equal(domain?.url, 'http://example.com/')
  assert.equal(domain?.domain, '.example.com')
  assert.equal(cookieSetDetails({ name: 'missing', value: 'x' }), null)
})

test('migration copies cookies, writes the marker, and never reruns once marked', async () => {
  const { root, marker } = tempMarker()
  try {
    const from = fakeSession(sourceCookies)
    const to = fakeSession()
    const first = await migrateSessionCookies({ from: from.session, to: to.session, markerPath: marker, nowMs: now })
    assert.equal(first.status, 'migrated')
    assert.equal(first.cookiesCopied, 2)
    assert.equal(first.failed, 0)
    assert.equal(from.calls, 1)
    assert.equal(to.setCalls.length, 2)
    assert.equal(to.setCalls[0]?.value, 'secret')
    assert.equal(to.setCalls[1]?.domain, '.example.com')
    assert.equal(to.flushes, 1)
    assert.equal(from.listed.length, 3, 'copying must not remove anything from the source')
    const written = JSON.parse(readFileSync(marker, 'utf8')) as Record<string, unknown>
    assert.deepEqual(written, { doneAt: new Date(now).toISOString(), cookiesCopied: 2, failed: 0 })
    assert.deepEqual(readSessionMigrationMarker(marker), written)
    assert.match(readSessionMigrationNotice(marker), /已迁移 2 个站点/)
    assert.equal(existsSync(marker), true)

    const second = await migrateSessionCookies({ from: from.session, to: to.session, markerPath: marker, nowMs: now + 10_000 })
    assert.equal(second.status, 'already-migrated')
    assert.equal(from.calls, 1, 'the marker makes the migration idempotent')
    assert.equal(to.setCalls.length, 2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a failed set is counted, reported, and does not stop the other cookies', async () => {
  const { root, marker } = tempMarker()
  try {
    const from = fakeSession([
      { name: 'bad', value: 'one', domain: 'a.test' },
      { name: 'good', value: 'two', domain: 'b.test' }
    ])
    const to = fakeSession()
    to.failWhen((details) => details.name === 'bad')
    const result = await migrateSessionCookies({ from: from.session, to: to.session, markerPath: marker, nowMs: now })
    assert.equal(result.cookiesCopied, 1)
    assert.equal(result.failed, 1)
    assert.match(result.notice, /有 1 个站点无法迁移/)
    assert.equal(to.setCalls.length, 2, 'one refusal must not stop the next cookie')
    const written = readSessionMigrationMarker(marker)
    assert.equal(written?.cookiesCopied, 1)
    assert.equal(written?.failed, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('an unreadable source reports the unknown-failure notice and writes no marker', async () => {
  const { root, marker } = tempMarker()
  try {
    const from: MigrationSession = {
      cookies: {
        get: async () => {
          throw new Error('cookie database unavailable')
        },
        set: async () => undefined
      }
    }
    const to = fakeSession()
    const result = await migrateSessionCookies({ from, to: to.session, markerPath: marker, nowMs: now })
    assert.equal(result.status, 'read-failed')
    assert.equal(result.failed, -1)
    assert.match(result.notice, /原因未知/)
    assert.equal(existsSync(marker), false, 'a retry must remain possible after a source read failure')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('openWebSession runs migration only in split layout', async () => {
  const { root, marker } = tempMarker()
  try {
    const sharedSession = fakeSession(sourceCookies).session
    const shared = await openWebSession(planPartitions('shared'), {
      defaultSession: sharedSession,
      fromPartition: () => {
        throw new Error('shared layout must not open a web partition')
      }
    }, marker)
    assert.equal(shared, sharedSession)
    assert.equal(existsSync(marker), false)

    const from = fakeSession(sourceCookies)
    const to = fakeSession()
    let requested = ''
    const target = await openWebSession(planPartitions('split'), {
      defaultSession: from.session,
      fromPartition: (name) => {
        requested = name
        return to.session
      }
    }, marker)
    assert.equal(target, to.session)
    assert.equal(requested, 'persist:aster-web')
    assert.equal(to.setCalls.length, 2)
    assert.equal(from.calls, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
