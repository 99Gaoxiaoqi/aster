import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'

export const BENCH_LOCK_DEFAULT = 'D:/tmp/bench-owner.txt'
export const BENCH_STALE_MS = 2 * 60 * 60 * 1000
const START_TOLERANCE_MS = 2000
const OWNER_LINE = /^pid=(\d+) start=(\d+) agent=(.*)$/

export function parseLock(raw) {
  const lines = raw.replace(/\r\n/g, '\n').split('\n')
  while (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  if (lines.length !== 3 || lines.some((line) => line.trim() === '')) return null
  const owner = OWNER_LINE.exec(lines[0])
  const at = Date.parse(lines[1])
  if (!owner || !Number.isFinite(at) || !lines[2].startsWith('command:')) return null
  return {
    lines,
    pid: Number(owner[1]),
    startedAt: Number(owner[2]),
    agent: owner[3],
    at,
    command: lines[2].slice('command:'.length).trim()
  }
}

export function makeLockText(identity, purpose, command, now = Date.now()) {
  return `pid=${identity.pid} start=${Math.round(identity.startedAt)} agent=${identity.agent}\n${new Date(now).toISOString()}\ncommand: ${command}; purpose: ${purpose}\n`
}

export function selfIdentity() {
  return {
    pid: process.pid,
    startedAt: Date.now() - Math.round(process.uptime() * 1000),
    agent: process.env.ASTER_BENCH_OWNER || process.env.SLOCK_CURRENT_AGENT_ID || process.env.SLOCK_AGENT_ID || 'unknown'
  }
}

export function processAlive(pid) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

/** Windows process start in epoch milliseconds; null when it cannot be read. */
export function processStartTime(pid) {
  if (process.platform !== 'win32') return null
  const command = `$p=Get-Process -Id ${pid} -ErrorAction Stop; ([DateTimeOffset]$p.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds()`
  const result = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command], {
    encoding: 'utf8',
    timeout: 10000,
    maxBuffer: 1024 * 1024
  })
  if (result.status !== 0) return null
  const value = Number(result.stdout.trim())
  return Number.isFinite(value) ? value : null
}

export function nestedLockBypass(env = process.env) {
  return env.ASTER_BENCH_LOCK_NESTED === '1'
}

/**
 * Pure decision over one lock reading. The caller supplies the clock and process probes so the
 * three cases (live foreign pid, dead pid, nested bypass) are testable without spawning anything.
 */
export function judgeLock(raw, {
  selfPid,
  selfStartedAt,
  now = Date.now(),
  isAlive = processAlive,
  startedAtOf = processStartTime
} = {}) {
  const parsed = parseLock(raw)
  if (!parsed) return { kind: 'corrupt', raw }
  if (parsed.pid === selfPid && Math.abs(parsed.startedAt - selfStartedAt) <= START_TOLERANCE_MS) {
    return { kind: 'reentrant', parsed }
  }
  if (!isAlive(parsed.pid)) return { kind: 'stale', reason: 'owner pid is dead', parsed }
  const actualStart = startedAtOf(parsed.pid)
  if (actualStart !== null && Math.abs(actualStart - parsed.startedAt) > START_TOLERANCE_MS) {
    return { kind: 'stale', reason: 'owner pid was reused', parsed }
  }
  if (now - parsed.at > BENCH_STALE_MS) return { kind: 'stale', reason: 'lock is older than two hours', parsed }
  return { kind: 'conflict', parsed }
}

export function acquireBenchLock({
  purpose,
  command,
  lockPath = process.env.ASTER_BENCH_LOCK || BENCH_LOCK_DEFAULT,
  identity = selfIdentity(),
  now = Date.now(),
  env = process.env
} = {}) {
  if (nestedLockBypass(env)) return { ok: true, nested: true, identity, release: () => {} }
  const text = makeLockText(identity, purpose, command, now)
  fs.mkdirSync(path.dirname(lockPath), { recursive: true })

  let release
  release = () => {
    try {
      if (fs.readFileSync(lockPath, 'utf8') === text) fs.unlinkSync(lockPath)
    } catch {
      // Another writer already removed or replaced it.
    }
  }

  try {
    fs.writeFileSync(lockPath, text, { encoding: 'utf8', flag: 'wx' })
    return { ok: true, identity, text, release }
  } catch (error) {
    if (error.code !== 'EEXIST') throw error
  }

  const raw = fs.readFileSync(lockPath, 'utf8')
  const verdict = judgeLock(raw, {
    selfPid: identity.pid,
    selfStartedAt: identity.startedAt,
    now
  })
  if (verdict.kind === 'corrupt') {
    return { ok: false, raw: raw.trimEnd(), identity, reason: 'lock file is not three readable pid/time/command lines' }
  }
  if (verdict.kind === 'conflict') {
    return { ok: false, raw: raw.trimEnd(), reason: `another bench is running (pid ${verdict.parsed.pid})` }
  }
  if (verdict.kind === 'reentrant') {
    fs.writeFileSync(lockPath, text)
    return { ok: true, identity, text, release }
  }
  if (verdict.kind === 'stale') {
    const warning = `bench lock: stale lock (${verdict.parsed.lines[1]}; ${verdict.reason}) taken over by pid ${identity.pid}`
    fs.writeFileSync(lockPath, text)
    return { ok: true, identity, text, release, warning }
  }
  throw new Error(`unknown lock verdict: ${verdict.kind}`)
}
