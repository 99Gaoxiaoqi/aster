/**
 * @kind regression
 *
 * Two files write the same Markdown: `src/main/skill-recorder.ts` (authoritative) and
 * `src/renderer/src/skill-recording.ts` (a second copy, because a renderer file may not import from
 * `src/main`). Two implementations of one format drift - that is the whole reason this project keeps
 * a single scanner and a single history store - so the two are held together here by a test rather
 * than by a comment claiming it.
 *
 * The assertion is on what **replays**, not on the wording: the readable half may describe a step
 * differently, but the fenced block has to survive a round trip through the main process's own
 * parser and come back as the same steps. If the fence, the heading or the JSON shape drifts, that
 * fails; if someone rewords "Click the button", it does not - and that difference is deliberate.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { parseSkill, recordStep, renderSkill } from '../src/main/skill-recorder'
import { renderSteps } from '../src/renderer/src/skill-recording'

const recorded = [
  recordStep({ action: 'go', url: 'https://example.com/search?q=aster' }),
  recordStep({ action: 'fill', target: { tag: 'input', name: 'q' }, value: 'aster browser' }),
  recordStep({ action: 'fill', target: { tag: 'input', name: 'pw', secret: true }, value: 'hunter2' }),
  recordStep({ action: 'select', target: { tag: 'select', id: 'sort' }, option: 'Newest' }),
  recordStep({ action: 'check', target: { tag: 'input', id: 'remember' }, checked: true }),
  recordStep({ action: 'click', target: { tag: 'button', label: 'Search' } })
]

test('both renderers produce a file the main process can read back', () => {
  const fromMain = renderSkill({ name: 'Search', steps: recorded })
  const fromRenderer = renderSteps('Search', recorded)

  // Control: the authoritative one really does round-trip, so a failure below is about the copy.
  assert.deepEqual(parseSkill(fromMain), recorded)
  assert.deepEqual(parseSkill(fromRenderer), recorded, 'the copy must replay the same steps')
})

test('the copy keeps the password out of the file too', () => {
  // The renderer is the side that actually writes; a placeholder that only main understands would
  // put `hunter2` into the skills folder from here.
  const written = renderSteps('Sign in', [recorded[2] as (typeof recorded)[number]])
  assert.equal(written.includes('hunter2'), false)
  assert.ok(written.includes('[[secret]]'), 'the placeholder travels with the step')
})

test('an empty recording is refused by both renderers', () => {
  // A skill with no steps opens fine and does nothing, so neither side may write one. The renderer
  // used to render the empty case (and this test used to require that, so a file with `Replay: []`
  // could be produced by one renderer and accepted by the save door); both refuse now.
  assert.throws(() => renderSkill({ name: 'Empty', steps: [] }), /no steps/)
  assert.throws(() => renderSteps('Empty', []), /no steps/)
  // A file written before the guard existed is still not replayable: the parser answers "nothing to
  // replay" rather than an empty list, so an old empty skill is not offered as a run.
  const stale = ['# Empty', '', '## Steps', '', '## Replay', '', '```json', '[]', '```', ''].join('\n')
  assert.equal(parseSkill(stale), null, 'nothing to replay is not an empty skill')
})

test('a name is what appears as the heading, and it is not injected', () => {
  const written = renderSteps('Search\n# not a heading', recorded)
  const heading = written.split('\n')[0] ?? ''
  assert.equal(heading.startsWith('# Search'), true)
  // The name lands on the first line only: a newline inside it must not create a second document.
  assert.equal(written.split('\n').filter((line) => line === '# not a heading').length, 1)
})
