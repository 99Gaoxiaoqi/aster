/**
 * @kind regression
 *
 * A second launch exists to hand its arguments over, then it has to end.
 *
 * The defect: `app.quit()` was called as soon as `requestSingleInstanceLock()` answered false. That call
 * does not end a process before `ready`; when `ready` arrived, `bootstrap()` ran a second copy of every
 * service and the process was measured still alive 91.7 seconds after the link had already opened. Every
 * link from another program left one more process behind - invisible to the person, accumulating on the
 * machine.
 *
 * The exit now happens in `whenReady`, explicitly, and only a process that owns the lock reaches
 * `bootstrap()`. What this gate can prove is the shape; only a real window can prove the delay - that
 * reading is Aster_test's, and the criterion is "forward succeeded, then the process exits within a
 * bounded time". It is not covered here and must not be claimed from a green suite.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const root = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const main = readFileSync(join(root, 'src', 'main', 'index.ts'), 'utf8')

const between = (source: string, from: string, to: string): string => {
  const start = source.indexOf(from)
  assert.ok(start >= 0, `missing start: ${from}`)
  const end = source.indexOf(to, start)
  assert.ok(end > start, `missing end after ${from}: ${to}`)
  return source.slice(start, end)
}

test('losing the lock no longer relies on app.quit() before ready', () => {
  const lock = between(main, 'const gotSingleInstance = app.requestSingleInstanceLock()', "/** The user's key changes")
  assert.doesNotMatch(lock, /app\.quit\(\)/, 'quit before ready is the shape that left the process alive')
})

test('a process without the lock exits in whenReady and never starts the app', () => {
  const ready = between(main, 'app.whenReady().then(() => {', "app.on('second-instance'")
  const exit = ready.indexOf('app.exit(0)')
  const bootstrap = ready.indexOf('void bootstrap()')
  assert.ok(exit >= 0, 'the second instance no longer exits explicitly')
  assert.ok(bootstrap > exit, 'bootstrap must sit behind the lock check, not before it')
  assert.match(ready, /if \(!gotSingleInstance\)/, 'the exit is not tied to losing the lock')
})

test('the instance that owns the lock still opens what the second launch carried', () => {
  const handler = between(main, "app.on('second-instance'", "app.on('will-quit'")
  assert.match(handler, /for \(const url of targets\) openFromSystem\(url\)/, 'the forwarded link is no longer opened')
})
