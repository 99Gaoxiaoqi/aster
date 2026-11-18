/**
 * @kind regression
 *
 * Recording a skill is the one place in this app where something the person did is written to a
 * file that later leaves the machine. So the tests here are about what is *not* in the file: page
 * text, page markup, a title, and the value of a password field.
 *
 * The first gate is the important one, and it is written with a positive control. Asserting "the
 * sentinel is absent from the output" is only evidence if the sentinel was present in the input -
 * otherwise the test passes when the recorder never received anything, and keeps passing after the
 * fixture is broken. Both halves are asserted, in that order.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  ACTIONS,
  SECRET_PLACEHOLDER,
  parseSkill,
  recordStep,
  recordSteps,
  renderSkill,
  sanitizeUrl,
  type RawStep
} from '../src/main/skill-recorder'

/** A page's own text, chosen to be findable: nothing else in a recording could produce it. */
const PAGE_TEXT = 'SENTINEL-page-body-7f31a'

/**
 * A driver event as a real one arrives: the fields we want, plus everything the page happened to
 * carry at that moment. The extras are the whole point of the fixture.
 */
const clickOnThePage: RawStep = {
  action: 'click',
  target: { tag: 'BUTTON', id: 'checkout', label: 'Checkout' },
  pageText: `Order summary. ${PAGE_TEXT}`,
  pageHtml: `<main><p>${PAGE_TEXT}</p></main>`,
  pageTitle: `Shop - ${PAGE_TEXT}`,
  outerHtml: `<button id="checkout">Checkout</button>`,
  value: 'not this either'
}

test('a recording carries the action and nothing else the page was showing', () => {
  // Positive control first: the sentinel really is in what we handed over.
  assert.ok(JSON.stringify(clickOnThePage).includes(PAGE_TEXT), 'fixture must contain the sentinel')

  const [step] = recordSteps([clickOnThePage])
  const written = renderSkill({ name: 'Checkout', steps: [step] })

  assert.ok(JSON.stringify(step).includes('checkout'), 'the target survived')
  assert.equal(written.includes(PAGE_TEXT), false, 'page text reached the skill file')
  assert.equal(written.includes('<button'), false, 'page markup reached the skill file')
  assert.deepEqual(Object.keys(step).sort(), ['action', 'target'])
  assert.deepEqual(Object.keys(step.action === 'click' ? step.target : {}).sort(), ['id', 'label', 'tag'])
})

test('a password value is not written down, but the step still says where to type', () => {
  const step = recordStep({
    action: 'fill',
    target: { tag: 'input', name: 'pw', secret: true },
    value: 'correct-horse-battery'
  })
  assert.deepEqual(step, {
    action: 'fill',
    target: { tag: 'input', name: 'pw' },
    value: SECRET_PLACEHOLDER
  })
  const written = renderSkill({ name: 'Sign in', steps: [step] })
  assert.equal(written.includes('correct-horse-battery'), false)
  assert.ok(written.includes('the password'), 'the readable half says a password goes here')
})

test('an ordinary typed value is kept, because typing it is what the person did', () => {
  const step = recordStep({ action: 'fill', target: { tag: 'input', id: 'q' }, value: 'aster browser' })
  assert.deepEqual(step, { action: 'fill', target: { tag: 'input', id: 'q' }, value: 'aster browser' })
})

test('a recorded skill survives being written and read back', () => {
  const steps = recordSteps([
    { action: 'go', url: 'https://example.com/search?q=aster#top' },
    { action: 'fill', target: { tag: 'input', name: 'q' }, value: 'aster browser' },
    { action: 'select', target: { tag: 'select', id: 'sort' }, option: 'Newest' },
    { action: 'check', target: { tag: 'input', id: 'remember' }, checked: true },
    { action: 'enter', target: { tag: 'input', name: 'q' } },
    { action: 'click', target: { tag: 'button', label: 'Search' } },
    { action: 'submit', target: { tag: 'form', id: 'search' } }
  ])
  const written = renderSkill({ name: 'Search', steps, summary: 'Looks something up.' })
  assert.deepEqual(parseSkill(written), steps)
})

test('a URL keeps what makes it replayable and loses credentials', () => {
  assert.equal(sanitizeUrl('https://user:secret@example.com/a/b?q=1#x'), 'https://example.com/a/b?q=1#x')
  assert.equal(sanitizeUrl('javascript:alert(1)'), '')
  assert.equal(sanitizeUrl('not a url'), '')
  assert.throws(() => recordStep({ action: 'go', url: 'javascript:alert(1)' }), /http\(s\) url/)
})

test('a step that cannot be replayed is refused instead of stored', () => {
  assert.throws(() => recordStep({ action: 'click', target: { id: 'x' } } as RawStep), /needs a tag/)
  assert.throws(() => recordStep({ action: 'hover', target: { tag: 'div' } }), /Unknown action/)
  assert.throws(() => recordStep({ action: 'fill', target: { tag: 'input' }, value: 42 }), /string value/)
  assert.throws(() => recordStep({ action: 'check', target: { tag: 'input' } }), /boolean checked/)
  assert.throws(() => renderSkill({ name: 'Empty', steps: [] }), /no steps/)
  assert.equal(JSON.stringify(ACTIONS).includes('hover'), false)
})

test('a file the recorder did not write is not mistaken for an empty skill', () => {
  // A hand-written skill in the same folder: readable by a person, nothing to replay.
  assert.equal(parseSkill('# My notes\n\nWrite things down.\n'), null)
  assert.equal(parseSkill('```json\n[{"action":"hover"}]\n```\n'), null)
  assert.equal(parseSkill('```json\nnot json\n```\n'), null)
})
