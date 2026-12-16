import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import test from 'node:test'

const ROOT = resolve(process.env.ASTER_REPO_ROOT ?? process.cwd())

/**
 * `--help` used to fall through the runner's argument parser and start the whole suite. A question
 * must be answerable without taking the suite slot; these cases pin that boundary.
 */
function run(args: string[]) {
  const result = spawnSync(process.execPath, ['scripts/run-tests.mjs', ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 10_000,
    env: { ...process.env, ASTER_REPO_ROOT: ROOT }
  })
  return { status: result.status, output: `${result.stdout ?? ''}${result.stderr ?? ''}` }
}

test('run-tests --help prints usage without starting the suite', () => {
  const runResult = run(['--help'])
  assert.equal(runResult.status, 0, runResult.output)
  assert.match(runResult.output, /Usage: node scripts\/run-tests\.mjs/)
  assert.doesNotMatch(runResult.output, /combined:/, 'the suite ran instead of answering the question')
  assert.doesNotMatch(runResult.output, /# plan:/, 'the suite planned a run instead of answering the question')
})

test('run-tests --version answers without starting the suite', () => {
  const runResult = run(['--version'])
  assert.equal(runResult.status, 0, runResult.output)
  assert.match(runResult.output, /^run-tests \d+\.\d+\.\d+/)
  assert.doesNotMatch(runResult.output, /combined:/)
})

test('an unknown run-tests flag exits non-zero without starting the suite', () => {
  const runResult = run(['--not-a-flag'])
  assert.notEqual(runResult.status, 0, runResult.output)
  assert.match(runResult.output, /unknown option: --not-a-flag/)
  assert.doesNotMatch(runResult.output, /combined:/)
})

test('an invalid batching option is refused before compile or run', () => {
  const runResult = run(['--batch-size', '0'])
  assert.notEqual(runResult.status, 0, runResult.output)
  assert.match(runResult.output, /--batch-size needs a whole number of 1 or more/)
  assert.doesNotMatch(runResult.output, /# plan:/)
  assert.doesNotMatch(runResult.output, /combined:/)
})
