/**
 * @kind regression
 *
 * The metadata block is the only structured part of a skill file, and it is written by this repo and
 * read by this repo. A round trip that loses an input name or turns an icon into a broken img is the
 * failure these tests exist for: both are facts a person relies on after adding a market entry.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { coversHost, normaliseSite, parseSkillFile, renderSkillFile, skillDescription } from '../src/shared/skill-file.js'

test('an old skill with no frontmatter is all body, with empty metadata', () => {
  const parsed = parseSkillFile('# Weekly review\n\nOpen the queue.')
  assert.equal(parsed.body, '# Weekly review\n\nOpen the queue.')
  assert.deepEqual(parsed.meta.sites, [])
  assert.deepEqual(parsed.meta.inputs, [])
})

test('metadata written by renderSkillFile reads back unchanged', () => {
  const meta = {
    name: 'Daily digest',
    description: 'Collect and summarise.',
    version: '1.2.0',
    source: 'https://example.com/skills/digest',
    sites: ['news.example.com', 'www.Example.org/cart'],
    inputs: [{ name: 'topic', label: 'Topic', required: true, example: 'AI' }]
  }
  const text = renderSkillFile(meta, '# Daily digest\n\n1. Open the site.')
  const parsed = parseSkillFile(text)
  assert.deepEqual(parsed.meta, {
    name: 'Daily digest',
    description: 'Collect and summarise.',
    version: '1.2.0',
    source: 'https://example.com/skills/digest',
    sites: ['news.example.com', 'example.org'],
    inputs: meta.inputs
  })
  assert.equal(parsed.body, '# Daily digest\n\n1. Open the site.\n')
})

test('only a small data-url image is kept as an icon', () => {
  const png = 'data:image/png;base64,iVBORw0KGgo='
  const good = parseSkillFile(renderSkillFile({ sites: [], inputs: [], icon: png }, 'x'))
  assert.equal(good.meta.icon, png)
  const script = parseSkillFile('---\nicon: "javascript:alert(1)"\n---\nbody')
  assert.equal(script.meta.icon, undefined)
})

test('sites are hosts: a URL becomes its host, without www', () => {
  assert.equal(normaliseSite('https://www.GitHub.com/x?y=1'), 'github.com')
  assert.equal(normaliseSite('EXAMPLE.org'), 'example.org')
  assert.equal(coversHost('example.com', 'www.example.com'), true)
  assert.equal(coversHost('example.com', 'notexample.com'), false)
})

test('the description falls back to the first prose line', () => {
  assert.equal(skillDescription('---\ndescription: "Stated"\n---\nbody'), 'Stated')
  assert.equal(skillDescription('# Heading\n\n- Do **the** thing'), 'Do the thing')
})

test('an input can say how to draw it, what it means, and what it starts with', () => {
  const meta = {
    sites: ['example.com'],
    inputs: [
      { name: 'topic', label: 'Topic', description: 'What the digest is about.', type: 'text' as const, default: 'AI', required: true },
      { name: 'notes', type: 'multiline' as const, default: '' },
      { name: 'url', type: 'url' as const, placeholder: 'https://…' }
    ]
  }
  const parsed = parseSkillFile(renderSkillFile(meta, 'body'))
  assert.deepEqual(parsed.meta.inputs, meta.inputs)
})

test('a type this version does not know is read as no type, and the rest of the input survives', () => {
  // A newer file, or one written by hand: refusing the whole input would lose the field it declares.
  const text = '---\ninputs: [{"name":"when","type":"date","default":"today"}]\n---\nbody'
  assert.deepEqual(parseSkillFile(text).meta.inputs, [{ name: 'when', default: 'today' }])
})

test('an input written before types and defaults existed still parses unchanged', () => {
  // The shape wave 3 wrote; this must keep working after the extension, byte for byte.
  const text = '---\ninputs: [{"name":"topic","label":"Topic","example":"AI","required":true}]\n---\nbody'
  assert.deepEqual(parseSkillFile(text).meta.inputs, [
    { name: 'topic', label: 'Topic', example: 'AI', required: true }
  ])
})

test('a hand-typed input line is accepted, like the serializer output', () => {
  const text = '---\ninputs: [{"name":"query", "type":"text", "description":"What to search", "default":"aster"}]\n---\nbody'
  const [input] = parseSkillFile(text).meta.inputs
  assert.deepEqual(input, { name: 'query', type: 'text', description: 'What to search', default: 'aster' })
})

test('two inputs with one name keep the first: a form cannot post one key twice', () => {
  const text = '---\ninputs: [{"name":"q","label":"First"},{"name":"q","label":"Second"}]\n---\nbody'
  assert.deepEqual(parseSkillFile(text).meta.inputs.map((input) => input.label), ['First'])
})
