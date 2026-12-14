import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import path from 'node:path'
import test from 'node:test'
import { pathToFileURL } from 'node:url'

const root = process.env.ASTER_REPO_ROOT ?? process.cwd()
const requireFrom = createRequire(pathToFileURL(path.join(root, 'package.json')))
const { judgeLock, makeLockText, nestedLockBypass } = requireFrom(path.join(root, 'scripts', 'bench-lock.mjs')) as {
  judgeLock: (raw: string, options: Record<string, unknown>) => { kind: string; reason?: string }
  makeLockText: (identity: { pid: number; startedAt: number; agent: string }, purpose: string, command: string, now?: number) => string
  nestedLockBypass: (env: Record<string, string | undefined>) => boolean
}

const lock = (pid: number, startedAt: number, at = Date.now()) =>
  makeLockText({ pid, startedAt, agent: `agent-${pid}` }, 'suite', 'node scripts/run-tests.mjs', at)

test('a live foreign pid is a conflict', () => {
  const verdict = judgeLock(lock(4242, 1_000_000), {
    selfPid: 9999,
    selfStartedAt: 2_000_000,
    now: 1_001_000,
    isAlive: () => true,
    startedAtOf: () => 1_000_000
  })
  assert.equal(verdict.kind, 'conflict')
})

test('a dead pid is stale and can be taken over', () => {
  const verdict = judgeLock(lock(4242, 1_000_000), {
    selfPid: 9999,
    selfStartedAt: 2_000_000,
    now: 1_001_000,
    isAlive: () => false,
    startedAtOf: () => null
  })
  assert.equal(verdict.kind, 'stale')
  assert.match(verdict.reason ?? '', /dead/)
})

test('a reused pid with a different start time is stale', () => {
  const verdict = judgeLock(lock(4242, 1_000_000), {
    selfPid: 9999,
    selfStartedAt: 2_000_000,
    now: 1_001_000,
    isAlive: () => true,
    startedAtOf: () => 1_500_000
  })
  assert.equal(verdict.kind, 'stale')
  assert.match(verdict.reason ?? '', /reused/)
})

test('the same pid and start time is a reentrant owner', () => {
  const verdict = judgeLock(lock(4242, 1_000_000), {
    selfPid: 4242,
    selfStartedAt: 1_001_000,
    now: 1_001_000,
    isAlive: () => true,
    startedAtOf: () => 1_000_000
  })
  assert.equal(verdict.kind, 'reentrant')
})

test('NESTED=1 bypasses the lock for the lane-check child', () => {
  assert.equal(nestedLockBypass({ ASTER_BENCH_LOCK_NESTED: '1' }), true)
  assert.equal(nestedLockBypass({ ASTER_BENCH_LOCK_NESTED: '0' }), false)
})
