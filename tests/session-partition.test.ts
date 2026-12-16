/**
 * @kind regression
 *
 * The invariants that stand between "sessions are split" and "everyone was silently logged out, or a private
 * tab quietly persisted its history". Each assertion names the failure it prevents, because a partition name
 * that is merely wrong throws nothing - it just behaves differently after a restart.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  PRIVATE_PARTITION,
  SHELL_PARTITION,
  WEB_PARTITION,
  handlerGaps,
  isPersistedPartition,
  isShellSender,
  migrationNotice,
  parseLayout,
  partitionViolations,
  expiryInSeconds,
  planCookieCopy,
  planPartitions
} from '../src/main/session-partition.js'

test('the private partition is never persisted, because that prefix is the whole mechanism', () => {
  assert.equal(isPersistedPartition(PRIVATE_PARTITION), false)
  for (const layout of ['shared', 'split'] as const) {
    assert.equal(isPersistedPartition(planPartitions(layout).private), false)
  }
})

test('persisting the private partition is reported as a violation, not accepted quietly', () => {
  const broken = { ...planPartitions('split'), private: 'persist:aster-private' }
  const problems = partitionViolations(broken)
  assert.ok(
    problems.some((problem) => problem.includes('must not be persisted')),
    'a private tab that writes to disk still works, so nothing else would catch this'
  )
})

test('a split layout persists both surfaces and keeps them distinct', () => {
  const plan = planPartitions('split')
  assert.deepEqual(partitionViolations(plan), [])
  assert.equal(isPersistedPartition(plan.shell), true)
  assert.equal(isPersistedPartition(plan.web), true)
  assert.notEqual(plan.shell, plan.web)
})

test('a split layout whose two names are equal is a rename, not a split', () => {
  const plan = { ...planPartitions('split'), web: SHELL_PARTITION }
  assert.ok(partitionViolations(plan).some((problem) => problem.includes('or the split is a rename')))
})

test('a split layout that forgets persist: is a violation, because every login would vanish on restart', () => {
  const plan = { ...planPartitions('split'), web: 'aster-web' }
  assert.ok(partitionViolations(plan).some((problem) => problem.includes('every login is lost')))
})

test('the shared layout is today’s behaviour and says so, rather than pretending to be split', () => {
  const plan = planPartitions('shared')
  assert.deepEqual(partitionViolations(plan), [])
  assert.equal(plan.shell, plan.web, 'shared means pages and shell are one session')
})

test('a shared layout that quietly splits one surface is reported', () => {
  const plan = { ...planPartitions('shared'), web: WEB_PARTITION }
  assert.ok(partitionViolations(plan).some((problem) => problem.includes('must put pages and shell in one partition')))
})

test('a partition name with a separator or a space is refused before Electron sees it', () => {
  for (const bad of ['persist:aster/web', 'aster web', 'persist:', '']) {
    const plan = { ...planPartitions('split'), web: bad }
    assert.ok(partitionViolations(plan).length > 0, `${JSON.stringify(bad)} should not be accepted`)
  }
})

test('an unreadable layout setting falls back to shared, so a typo cannot relocate a login', () => {
  for (const raw of ['SPLIT ', 'split', 'shared', '', null, 42, {}, 'splt']) {
    const layout = parseLayout(raw)
    assert.ok(layout === 'shared' || layout === 'split')
  }
  assert.equal(parseLayout('splt'), 'shared', 'a misspelling must not become a split migration')
  assert.equal(parseLayout(undefined), 'shared')
  assert.equal(parseLayout(' SPLIT '), 'split', 'a correct value written carelessly still works')
})

test('every session missing a permission or adblock handler is named', () => {
  const gaps = handlerGaps([SHELL_PARTITION, WEB_PARTITION, PRIVATE_PARTITION], {
    permissions: [SHELL_PARTITION],
    adblock: [SHELL_PARTITION, WEB_PARTITION]
  })
  assert.equal(gaps.length, 3, 'the web and private sessions both lack permissions, and private lacks adblock')
  assert.ok(gaps.some((gap) => gap.includes(WEB_PARTITION) && gap.includes('permission')))
  assert.ok(gaps.some((gap) => gap.includes(PRIVATE_PARTITION) && gap.includes('adblock')))
})

test('a session with both handlers reports no gap, so the check can come back clean', () => {
  const sessions = [SHELL_PARTITION, WEB_PARTITION]
  assert.deepEqual(handlerGaps(sessions, { permissions: sessions, adblock: sessions }), [])
})

test('the shared layout names one session twice, and that must not read as two problems', () => {
  const plan = planPartitions('shared')
  // The natural call site passes all three names; in shared, shell and web are the same string.
  const gaps = handlerGaps([plan.shell, plan.web, plan.private], { permissions: [], adblock: [] })
  assert.equal(gaps.length, 4, 'two distinct sessions × two handlers')
  assert.equal(new Set(gaps).size, gaps.length, 'no complaint appears twice')
})

test('IPC is accepted from the shell by identity, and refused from any other webContents', () => {
  assert.equal(isShellSender(7, 7), true)
  assert.equal(isShellSender(8, 7), false, 'a page in another webContents must not reach a privileged channel')
  assert.equal(isShellSender(7, null), false, 'a closed window refuses everything rather than everything matching')
})

test('a migration that lost some sites says so, with the count and a way forward', () => {
  const notice = migrationNotice(64, 6)
  assert.match(notice, /6 个站点无法迁移/)
  assert.match(notice, /重新登录/)
  assert.match(notice, /旧数据没有删除/, 'the user needs to know a rollback is still possible')
})

test('a migration that copied everything says so briefly, and one that copied nothing says nothing', () => {
  assert.equal(migrationNotice(0, 0), '', 'no sites and no failures is not news')
  assert.match(migrationNotice(12, 0), /12 个站点的登录态/)
})

test('a nonsense migration count is reported as unknown rather than as a success', () => {
  assert.match(migrationNotice(-1, 0), /未知/)
  assert.match(migrationNotice(5, -3), /未知/)
})

test('an expiry in milliseconds is recognised, so a live cookie is not reported as long expired', () => {
  const nowSeconds = 1_700_000_000
  // Date.now() shape: must be divided, not compared against seconds.
  assert.equal(expiryInSeconds(1_800_000_000_000), 1_800_000_000)
  assert.equal(expiryInSeconds(1_800_000_000), 1_800_000_000, 'seconds pass through untouched')
  assert.equal(expiryInSeconds(undefined), null, 'a session cookie has no expiry')
  assert.equal(expiryInSeconds('soon'), null)
  assert.ok(expiryInSeconds(1_800_000_000_000)! > nowSeconds, 'the millisecond form must survive as the future')
})

test('an expired cookie is skipped with a reason instead of counted as a migration failure', () => {
  const plan = planCookieCopy([
    { name: 'live', domain: '.example.com', expirationDate: 1_800_000_000 },
    { name: 'dead', domain: '.example.com', expirationDate: 1_600_000_000 }
  ], 1_700_000_000)
  assert.deepEqual(plan.copy.map((cookie) => cookie.name), ['live'])
  assert.deepEqual(plan.skipped, [{ name: 'dead', reason: 'already expired' }])
})

test('a session cookie is copied, because losing it logs the user out on the next request', () => {
  const plan = planCookieCopy([{ name: 'session', domain: '.example.com' }], 1_700_000_000)
  assert.equal(plan.copy.length, 1)
  assert.equal(plan.copy[0]?.expirationDate, undefined)
})

test('a cookie without a leading dot stays host-only, so a copy does not widen its scope', () => {
  const plan = planCookieCopy([
    { name: 'narrow', domain: 'example.com' },
    { name: 'wide', domain: '.example.com' }
  ], 1_700_000_000)
  const narrow = plan.copy.find((cookie) => cookie.name === 'narrow')
  const wide = plan.copy.find((cookie) => cookie.name === 'wide')
  assert.equal(narrow?.hostOnly, true, 'setting this as a domain cookie would send it to subdomains')
  assert.equal(wide?.hostOnly, false)
})

test('an unnamed or non-object entry is skipped by name rather than throwing', () => {
  const plan = planCookieCopy([{ name: '   ' }, null, 'cookie', { domain: '.example.com' }], 1_700_000_000)
  assert.deepEqual(plan.copy, [])
  assert.equal(plan.skipped.length, 2)
  assert.match(plan.skipped[0]?.reason ?? '', /no name/)
})

test('an empty cookie list plans an empty copy rather than an error', () => {
  assert.deepEqual(planCookieCopy([], 1_700_000_000), { copy: [], skipped: [] })
})

test('a planned copy keeps the value and same-site policy, not just the address', () => {
  const plan = planCookieCopy(
    [{ name: 'sid', value: 'secret', domain: '.example.com', path: '/app', sameSite: 'strict' }],
    1_700_000_000
  )
  assert.equal(plan.copy[0]?.value, 'secret')
  assert.equal(plan.copy[0]?.sameSite, 'strict')
  assert.equal(plan.copy[0]?.path, '/app')
})
