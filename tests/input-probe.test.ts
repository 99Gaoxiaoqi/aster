/**
 * @kind regression
 *
 * The probe decides whether a tab holds typing nobody has submitted, and it decides it before every sweep.
 * Both directions of error are expensive and both are silent:
 *
 *   A false "yes" keeps a tab loaded forever - the sweep's whole job is undone by markup nobody typed into.
 *   A false "no" reloads a page over someone's half-written message, which cannot be recovered.
 *
 * The negative controls below are the ones the probe was written for and had no test for: an empty form, a
 * form whose only content is a placeholder, and a field the page filled and then cleared. Each of them is
 * markup that *looks* like input to a careless implementation.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { INPUT_PROBE, inputProbeHolds } from '../src/main/input-probe.js'

interface FakeField {
  tagName: string
  type?: string
  value?: string
  defaultValue?: string
  innerText?: string
}

const doc = (fields: FakeField[]) => ({ querySelectorAll: () => fields })

test('an empty form holds nothing', () => {
  assert.equal(inputProbeHolds(doc([{ tagName: 'INPUT', value: '', defaultValue: '' }])), false)
  assert.equal(inputProbeHolds(doc([])), false)
})

test('a placeholder is not a typed value', () => {
  // The placeholder lives in an attribute, never in `value`; a probe that read it would never sleep a tab.
  assert.equal(inputProbeHolds(doc([{ tagName: 'INPUT', value: '', defaultValue: '', placeholder: 'Search…' } as FakeField])), false)
  assert.equal(INPUT_PROBE.includes('placeholder'), false, 'the source must not read the placeholder at all')
})

test('a field the page filled and then cleared holds nothing', () => {
  assert.equal(inputProbeHolds(doc([{ tagName: 'TEXTAREA', value: '', defaultValue: '' }])), false)
})

test('whitespace is not typing', () => {
  assert.equal(inputProbeHolds(doc([{ tagName: 'INPUT', value: '   ', defaultValue: '' }])), false)
})

test('a value equal to the default is markup, not typing', () => {
  // A search box that ships with "Search…" in its value is not somebody's work.
  assert.equal(inputProbeHolds(doc([{ tagName: 'INPUT', value: 'Search…', defaultValue: 'Search…' }])), false)
})

test('typing into a field holds the tab', () => {
  assert.equal(inputProbeHolds(doc([{ tagName: 'INPUT', value: 'a half-written message', defaultValue: '' }])), true)
  assert.equal(inputProbeHolds(doc([{ tagName: 'TEXTAREA', value: 'draft', defaultValue: '' }])), true)
  assert.equal(inputProbeHolds(doc([{ tagName: 'DIV', innerText: 'typed into a contenteditable' }])), true)
})

test('fields whose value is never typing are skipped before anything is read', () => {
  for (const type of ['hidden', 'submit', 'button', 'reset', 'checkbox', 'radio', 'file', 'image']) {
    assert.equal(inputProbeHolds(doc([{ tagName: 'INPUT', type, value: 'on', defaultValue: '' }])), false, type)
  }
  // An input with no type attribute is a text field and must still count.
  assert.equal(inputProbeHolds(doc([{ tagName: 'INPUT', value: 'x', defaultValue: '' }])), true)
})

test('one typed field among many empty ones is enough', () => {
  assert.equal(
    inputProbeHolds(
      doc([
        { tagName: 'INPUT', type: 'hidden', value: 'csrf' },
        { tagName: 'INPUT', value: '', defaultValue: '' },
        { tagName: 'INPUT', value: 'real typing', defaultValue: '' }
      ])
    ),
    true
  )
})
