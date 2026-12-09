/**
 * @kind regression
 *
 * A successful import answers the first-run question, so the next launch must not ask it again.
 *
 * The defect this pins: the wizard recorded the answer only from 开始使用 and 不再导入. A person who used
 * 导入所选数据, saw "导入成功" and closed the window was asked the same question on every launch - the
 * import worked, and the answer was still lost.
 *
 * What must stay true:
 * - a run that came back done records the answer (criterion 1);
 * - a run that was busy or refused, a failed call, and an import with nothing selected do not reach that
 *   write (criterion 2) - `onImported` is called only in the panel's `done` branch, which this also pins;
 * - the two existing paths still record and hide (criterion 3);
 * - the write is attached to the result, not to the button: the handler is `onImported`, and nothing in the
 *   wizard records the answer when the run button is pressed (criterion 4);
 * - the card stays up after the write, because the per-category result is what the person just asked for.
 *
 * This is a source gate, not a render test: the renderer has no component test harness here, and the shape
 * being pinned (which callback writes, which one hides) is exactly what a render test would be asserting
 * through DOM anyway. The window reading is Aster_test's.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const root = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const wizard = readFileSync(join(root, 'src', 'renderer', 'src', 'first-run.tsx'), 'utf8')
const panel = readFileSync(join(root, 'src', 'renderer', 'src', 'import-panel.tsx'), 'utf8')

/** A block bounded by two exact strings, both of which must exist, so a rename fails instead of passing empty. */
const between = (source: string, from: string, to: string): string => {
  const start = source.indexOf(from)
  assert.ok(start >= 0, `missing start: ${from}`)
  const end = source.indexOf(to, start)
  assert.ok(end > start, `missing end after ${from}: ${to}`)
  return source.slice(start, end + to.length)
}

const recordAnswer = between(wizard, 'const recordAnswer = useCallback(', '}, [t])')
const finish = between(wizard, 'const finish = useCallback(', '}, [recordAnswer])')
const imported = between(wizard, 'const imported = useCallback(', '}, [recordAnswer])')

test('a finished import records the answer', () => {
  assert.match(recordAnswer, /window\.aster\.firstRun\.done\(\)/, 'the shared answer write is gone')
  assert.match(imported, /recordAnswer\(\)/, 'the import handler no longer records the answer')
})

test('the panel is wired so an import can record at all', () => {
  // Positive control: without this prop the handler above is dead code and the test above passes vacuously.
  assert.match(wizard, /<ImportPanel[\s\S]*?onImported=\{imported\}/, 'the wizard does not pass onImported')
})

test('the card stays up after the write, so the per-category result is readable', () => {
  assert.doesNotMatch(imported, /setNeeded\(false\)/, 'a finished import closes the card before its result is read')
  assert.match(finish, /if \(await recordAnswer\(\)\) setNeeded\(false\)/, 'finishing no longer hides the card')
})

test('only a run that came back done reaches the answer', () => {
  const run = between(panel, 'const answer = await api.run(', '}, [api, categories, onImported, selectedProfiles, source, t])')
  const busy = run.indexOf("answer.status === 'busy'")
  const refused = run.indexOf("answer.status === 'refused'")
  const done = run.indexOf('onImported?.(answer.result)')
  assert.ok(busy >= 0 && refused >= 0, 'the busy/refused branches are gone, so a failed run would answer')
  assert.ok(done > busy && done > refused, 'onImported is no longer the branch that runs after busy and refused')
  assert.match(run, /catch \(error\)/, 'a failed import call must stay out of the answer path')
})

test('nothing records the answer when the run button is pressed', () => {
  // Criterion 4: the flag follows the result, not the press. The only call site is the imported handler.
  const firstRunWrites = wizard.match(/window\.aster\.firstRun\.done\(\)/g) ?? []
  assert.equal(firstRunWrites.length, 1, 'more than one place writes the first-run answer')
})
