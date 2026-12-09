/**
 * @kind regression
 *
 * One failed `--version` must not become five minutes of "no CLI installed".
 *
 * On a quiet machine the real `claude.exe` answered in 0.45-6.0 s, so a 5 s budget failed some cold
 * starts; the failure was then cached, the catalog dropped the row, and the composer told a person who
 * had a working CLI to install one. Three separate claims are checked here:
 *
 *   a failure is not cached (the next look asks again),
 *   a success and a missing command still are (a look runs two processes),
 *   the three ways to fail produce three different reasons, and the state carries them verbatim.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { CLAUDE_ENGINE } from '../src/shared/engines'
import {
  detectCliEngines,
  forgetCliEngines,
  probeCliEngines,
  unusableEngines,
  type DetectOptions,
  type ProcessAnswer
} from '../src/agent/cli-detect'

const env = { PATH: 'C:\\mock', PATHEXT: '.EXE' }

const looking = (answer: (command: string) => ProcessAnswer, both = false): { options: DetectOptions; runs: string[] } => {
  const runs: string[] = []
  return {
    runs,
    options: {
      env,
      platform: 'win32' as const,
      exists: (path) => path === 'C:\\mock\\claude.exe' || (both && path === 'C:\\mock\\codex.exe'),
      run: async (command) => {
        runs.push(command)
        return answer(command)
      }
    }
  }
}

test('a found command that failed is probed again on the next look', async () => {
  forgetCliEngines()
  const { options, runs } = looking(() => ({ ok: false, stdout: '', stderr: 'boom', code: 1, durationMs: 12 }))
  const first = await probeCliEngines(options)
  const second = await probeCliEngines(options)
  assert.equal(runs.filter((entry) => entry.endsWith('claude.exe')).length, 2, 'the failure was cached, so the five minutes started without anyone noticing')
  assert.equal(first.find((entry) => entry.fact.id === CLAUDE_ENGINE)?.fact.available, false)
  assert.equal(second.find((entry) => entry.fact.id === CLAUDE_ENGINE)?.fact.available, false)
  forgetCliEngines()
})

test('a success and a missing command are remembered', async () => {
  forgetCliEngines()
  const { options, runs } = looking(() => ({ ok: true, stdout: '2.1.325 (Claude Code)', stderr: '', code: 0 }))
  await probeCliEngines(options)
  await probeCliEngines(options)
  assert.equal(runs.filter((entry) => entry.endsWith('claude.exe')).length, 1, 'a good answer was re-probed for no reason')
  assert.equal(runs.filter((entry) => entry.endsWith('codex.exe')).length, 0, 'a missing command was spawned')
  forgetCliEngines()

  // A machine with neither command is a stable answer too: two looks, no spawns.
  const nothing: string[] = []
  const missing: DetectOptions = {
    env,
    platform: 'win32',
    exists: () => false,
    run: async (command) => {
      nothing.push(command)
      return { ok: false, stdout: '', stderr: '' }
    }
  }
  await probeCliEngines(missing)
  await probeCliEngines(missing)
  assert.deepEqual(nothing, [], 'a command that is not there was spawned')
  forgetCliEngines()
})

test('three ways to fail read as three different sentences', async () => {
  forgetCliEngines()
  const timedOut = await detectCliEngines(
    looking(() => ({ ok: false, stdout: '', stderr: '', timedOut: true, code: null, durationMs: 15000 })).options
  )
  const exited = await detectCliEngines(
    looking(() => ({ ok: false, stdout: '', stderr: 'nope', code: 3, durationMs: 900 })).options
  )
  const noVersion = await detectCliEngines(
    looking(() => ({ ok: true, stdout: 'hello there', stderr: '', code: 0, durationMs: 800 })).options
  )
  const reason = (launches: Awaited<ReturnType<typeof detectCliEngines>>): string =>
    launches.find((entry) => entry.fact.id === CLAUDE_ENGINE)?.fact.reason ?? ''

  assert.match(reason(timedOut), /timed out after 15000 ms/, 'a timeout does not say it was a timeout')
  assert.match(reason(exited), /exited with 3/, 'a non-zero exit code is not reported')
  assert.match(reason(noVersion), /printed no version/, 'a command that ran but printed nothing usable is not reported')
  assert.notEqual(reason(timedOut), reason(exited))
  assert.notEqual(reason(exited), reason(noVersion))
  forgetCliEngines()
})

test('the state rows keep the reason and the kind, and hide nothing', async () => {
  forgetCliEngines()
  const launches = await detectCliEngines(
    looking(
      (command) =>
        command.endsWith('claude.exe')
          ? { ok: false, stdout: '', stderr: '', timedOut: true, code: null, durationMs: 15000 }
          : { ok: false, stdout: '', stderr: 'no codex.exe under the install directory', code: 1, durationMs: 5 },
      true
    ).options
  )
  const rows = unusableEngines(launches)
  const claude = rows.find((entry) => entry.id === CLAUDE_ENGINE)
  assert.equal(claude?.failure, 'timeout')
  assert.match(claude?.reason ?? '', /timed out/)
  assert.equal(rows.length, 2, 'both failures belong in the state, not only the slow one')
  forgetCliEngines()
})
