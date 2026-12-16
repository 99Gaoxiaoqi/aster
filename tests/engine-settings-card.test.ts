/**
 * @kind detection
 *
 * Settings › Agent, as a person reads it: two groups instead of one flat list, a model list inside every
 * usable engine, and a provider model field that offers what the endpoint actually answered without
 * taking the free-text field away.
 *
 * The three things this file is here to keep true:
 *
 *   groups    ours (which wait on the card above) and the commands on this computer (which wait on an
 *             install) are two sections, and an empty one is not headed
 *   models    a row's model list is the engine's own, and its tags come from `modelRowTag` - the rule the
 *             composer's menu already uses - rather than from a second rule that can drift
 *   copy      every engine this build ships says what it is in the reader's language, unknown ids get no
 *             sentence at all, and the provider list never offers a CLI's model as a provider model
 *
 * The wiring assertions are source-level because this repo has no DOM renderer in tests; they are the
 * cheap half. The behaviour they stand for is verified in a real window (the card's acceptance).
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import {
  engineSettingsGroups,
  engineModelChoices,
  engineSettingsRows,
  type EngineSettingsRow
} from '../src/shared/engine-settings.js'
import { CLAUDE_ENGINE, CODEX_ENGINE, DIRECT_ENGINE, PI_ENGINE, engineCatalog } from '../src/shared/engines.js'
import type { EngineInfo } from '../src/shared/engines.js'
import { providerModelChoices } from '../src/shared/provider-models.js'
import {
  engineAboutSentence,
  engineGroupLabel,
  engineModelPickLabel,
  engineNeedsConfigNext,
  providerModelCustomFieldLabel,
  providerModelCustomLabel,
  providerModelHint
} from '../src/renderer/src/copy/engine-settings.js'

const ROOT = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const read = (relative: string): string => readFileSync(join(ROOT, relative), 'utf8').replace(/\r\n/g, '\n')

const row = (over: Partial<EngineSettingsRow> & { id: string }): EngineSettingsRow => ({
  id: over.id,
  name: over.name ?? over.id,
  state: over.state ?? 'ready',
  models: over.models ?? 1,
  ...(over.reason === undefined ? {} : { reason: over.reason })
})

const engine = (over: Partial<EngineInfo> & { id: string }): EngineInfo => ({
  id: over.id,
  name: over.name ?? over.id,
  state: over.state ?? 'ready',
  supportsImages: false,
  models: over.models ?? [{ id: 'model-a', name: 'model-a', effortLevels: [] }],
  ...(over.version === undefined ? {} : { version: over.version })
})

test('the rows split into ours and this computer, keeping catalog order and dropping an empty group', () => {
  const rows = [row({ id: PI_ENGINE }), row({ id: DIRECT_ENGINE }), row({ id: CLAUDE_ENGINE }), row({ id: CODEX_ENGINE })]
  assert.deepEqual(
    engineSettingsGroups(rows).map((group) => [group.kind, group.rows.map((entry) => entry.id)]),
    [
      ['builtin', [PI_ENGINE, DIRECT_ENGINE]],
      ['cli', [CLAUDE_ENGINE, CODEX_ENGINE]]
    ]
  )
  // A machine with no CLI: one section, not an empty title pretending there is another.
  assert.deepEqual(engineSettingsGroups([row({ id: PI_ENGINE })]).map((group) => group.kind), ['builtin'])
  assert.deepEqual(engineSettingsGroups([]), [])
  // An id this build does not know is a program on this computer - the only other way an engine exists.
  assert.deepEqual(engineSettingsGroups([row({ id: 'future-cli' })]).map((group) => group.kind), ['cli'])
})

test('a model list carries the menu tags: default, last used, or neither - never both', () => {
  const choices = engineModelChoices(
    engine({
      id: PI_ENGINE,
      models: [
        { id: 'gpt-4.1', name: 'gpt-4.1', effortLevels: [], isDefault: true },
        { id: 'gpt-4.1-mini', name: 'gpt-4.1-mini', effortLevels: [] }
      ]
    }),
    'gpt-4.1-mini'
  )
  assert.deepEqual(
    choices.map((choice) => [choice.id, choice.tag]),
    [
      ['gpt-4.1', 'default'],
      ['gpt-4.1-mini', 'last']
    ]
  )
  // The engine's own default row never also says 上次, even when that is the model it was last used with.
  const onDefault = engineModelChoices(
    engine({
      id: PI_ENGINE,
      models: [{ id: 'gpt-4.1', name: 'gpt-4.1', effortLevels: [], isDefault: true }]
    }),
    'gpt-4.1'
  )
  assert.deepEqual(onDefault.map((choice) => choice.tag), ['default'])
  // A CLI's `default` row is the row a click already lands on: it carries no tag at all.
  const cliDefault = engineModelChoices(
    engine({
      id: CLAUDE_ENGINE,
      models: [
        { id: 'default', name: 'Default', effortLevels: [] },
        { id: 'sonnet', name: 'Sonnet', effortLevels: [] }
      ]
    }),
    'default'
  )
  assert.deepEqual(cliDefault.map((choice) => [choice.id, choice.tag]), [
    ['default', null],
    ['sonnet', null]
  ])
})

test('blank and repeated model ids are dropped, and a missing engine offers nothing', () => {
  const choices = engineModelChoices(
    engine({
      id: PI_ENGINE,
      models: [
        { id: '  ', name: 'blank', effortLevels: [] },
        { id: 'model-a', name: '', effortLevels: [] },
        { id: ' model-a ', name: 'again', effortLevels: [] },
        { id: 'model-b', name: 'model-b', effortLevels: [] }
      ]
    }),
    undefined
  )
  assert.deepEqual(choices.map((choice) => [choice.id, choice.name]), [
    ['model-a', 'model-a'],
    ['model-b', 'model-b']
  ])
  assert.deepEqual(engineModelChoices(undefined, 'model-a'), [], 'a row whose engine left the catalog must not borrow one')
})

test('every engine this build ships has its own sentence in both languages; unknown ids get none', () => {
  for (const id of [PI_ENGINE, DIRECT_ENGINE, CLAUDE_ENGINE, CODEX_ENGINE]) {
    const zh = engineAboutSentence(id, 'zh-CN')
    const en = engineAboutSentence(id, 'en')
    assert.ok(zh !== null && zh.length > 0, `${id} has no Chinese sentence`)
    assert.ok(en !== null && en.length > 0, `${id} has no English sentence`)
    assert.notEqual(zh, en, `${id} got one sentence for two languages`)
    assert.match(zh, /[\u4e00-\u9fff]/, `${id} is not Chinese in the Chinese window`)
  }
  // The question this copy answers: why are there two Asters? The two rows must say different things.
  assert.notEqual(engineAboutSentence(PI_ENGINE, 'zh-CN'), engineAboutSentence(DIRECT_ENGINE, 'zh-CN'))
  assert.notEqual(engineAboutSentence(PI_ENGINE, 'en'), engineAboutSentence(DIRECT_ENGINE, 'en'))
  assert.equal(engineAboutSentence('future-cli', 'zh-CN'), null, 'an engine nobody described got an invented sentence')
  assert.equal(engineAboutSentence('constructor', 'en'), null, 'a prototype key is not an engine')
})

test('the card copy is bilingual, and the "where to go next" line is not the state word', () => {
  for (const kind of ['builtin', 'cli'] as const) {
    assert.notEqual(engineGroupLabel(kind, 'zh-CN'), engineGroupLabel(kind, 'en'))
  }
  assert.notEqual(engineGroupLabel('builtin', 'zh-CN'), engineGroupLabel('cli', 'zh-CN'))
  assert.notEqual(engineNeedsConfigNext('zh-CN'), engineNeedsConfigNext('en'))
  assert.match(engineNeedsConfigNext('zh-CN'), /Agent/, 'the next step must name the card the person has to use')
  assert.notEqual(engineModelPickLabel('zh-CN'), engineModelPickLabel('en'))
  assert.notEqual(providerModelCustomLabel('zh-CN'), providerModelCustomLabel('en'))
  assert.notEqual(providerModelCustomFieldLabel('zh-CN'), providerModelCustomFieldLabel('en'))
  assert.notEqual(providerModelHint('zh-CN'), providerModelHint('en'))
})

test('the provider list is the in-app catalog twice folded into one: configured first, CLIs left out', () => {
  const engines = [
    engine({ id: DIRECT_ENGINE, models: [{ id: 'gpt-4.1', name: 'gpt-4.1', effortLevels: [], isDefault: true }] }),
    engine({ id: PI_ENGINE, models: [{ id: 'gpt-4.1', name: 'gpt-4.1', effortLevels: [], isDefault: true }] }),
    engine({ id: CLAUDE_ENGINE, models: [{ id: 'sonnet', name: 'Sonnet', effortLevels: [] }] })
  ]
  // Order is the catalog's (pi's block first); the same id from the other runner is the same option.
  assert.deepEqual(providerModelChoices(engines), ['gpt-4.1'])
  assert.deepEqual(
    providerModelChoices([
      engine({
        id: PI_ENGINE,
        models: [
          { id: 'deepseek-v4.1', name: 'deepseek-v4.1', effortLevels: [], isDefault: true },
          { id: 'qwen3.8-max', name: 'qwen3.8-max', effortLevels: [] }
        ]
      }),
      engine({
        id: DIRECT_ENGINE,
        models: [
          { id: 'deepseek-v4.1', name: 'deepseek-v4.1', effortLevels: [], isDefault: true },
          { id: 'qwen3.8-max', name: 'qwen3.8-max', effortLevels: [] }
        ]
      })
    ]),
    ['deepseek-v4.1', 'qwen3.8-max'],
    'the two in-app runners were counted as two lists instead of one'
  )
  assert.deepEqual(providerModelChoices(undefined), [], 'nothing discovered is the free-text field, not a guess')
  // A CLI-only catalog must not become a provider list.
  assert.deepEqual(providerModelChoices([engine({ id: CLAUDE_ENGINE })]), [])
})

test('the card draws its groups and an engine-level model picker, not one flat list', () => {
  const card = read('src/renderer/src/agent-engines-settings.tsx')
  assert.match(card, /engineSettingsGroups\(rows\)/, 'the card no longer groups its rows')
  assert.match(card, /engineGroupLabel\(group\.kind, language\)/, 'a group is drawn without its own heading')
  assert.match(card, /engineModelChoices\(engineById\(engines \?\? \[\], row\.id\), engineModels\[row\.id\]\)/, 'the row does not ask for its own engine\'s models')
  assert.match(card, /setPickedModels\(\(current\) => \(\{ \.\.\.current, \[row\.id\]: next \}\)\)/, 'the picker writes nowhere, so 使用 can only use the old pair')
  assert.match(card, /onClick=\{\(\) => useEngine\(row\.id, model\)\}/, '使用 does not send the model on screen')
  assert.match(card, /useLanguage\(\)/, 'the card has copy that changes with the language, and no subscription to it')
  // The "where to go next" line belongs to the state that needs it, and it is not the quoted reason.
  assert.match(card, /row\.state === 'needs-config' \?/, 'needs-config rows were left with no next step')
  assert.match(card, /engineNeedsConfigNext\(language\)/)
})

test('the provider card offers the catalog and keeps the free-text door open', () => {
  const card = read('src/renderer/src/provider-settings.tsx')
  assert.match(card, /providerModelChoices\(engines\)/, 'the provider card never reads the discovered models')
  assert.match(card, /value=\{listedModel \? model : ''\}/, 'the list does not fall back to 自定义 when the id is not one of its options')
  assert.match(card, /providerModelCustomLabel\(language\)/, 'the dropdown has no 自定义 row')
  // Both controls are always on screen and bound to the same `model`: a saved custom id must be visible
  // and editable on reopen, and no state may decide which of the two is showing.
  assert.match(
    card,
    /<input\s+aria-label=\{providerModelCustomFieldLabel\(language\)\}/,
    'the text field is conditional again, so a model the probe missed can be hidden behind a mode'
  )
  assert.doesNotMatch(card, /customModel|showCustomField/, 'a mode derived from "is it in the list" is back')
  // The duplicate CLI failure line moved out: the engines card states it once, with the next step.
  assert.ok(
    !/unavailableEngines/.test(card),
    'the provider card still repeats the CLIs\' failure sentences a second time'
  )
})

test('the catalog always echoes the configured id, which is why the picker has no mode to infer', () => {
  // The real-window failure this test pins: a saved custom id was counted as "in the list", so the text
  // field closed itself on reopen. `withConfiguredModel` front-loads the configured id with `isDefault`,
  // so "is it in the list" is true for every saved id - there is nothing to infer from.
  const engines = engineCatalog({
    model: 'mock-custom-218',
    hasKey: true,
    supportsImages: false,
    piAvailable: true,
    discovered: {
      pi: [{ id: 'mock-1', name: 'mock-1', effortLevels: [] }],
      direct: [{ id: 'mock-1', name: 'mock-1', effortLevels: [] }]
    }
  })
  const pi = engines.find((entry) => entry.id === PI_ENGINE)
  assert.equal(pi?.models[0]?.id, 'mock-custom-218', 'the configured id is no longer first')
  assert.equal(pi?.models[0]?.isDefault, true, 'the configurated echo is no longer marked')
  assert.ok(
    providerModelChoices(engines).includes('mock-custom-218'),
    'if this ever stops echoing, the card could legitimately tell typed ids from listed ones'
  )
})

test('the two-control model field gets one grid row per control inside Settings', () => {
  // The real-window bug this pins (#219): `.settings-pane .field > input, > select` puts BOTH controls in
  // `grid-row: 1 / span 2`, which is right for a field with one control and an overlap for a field with
  // two. A margin could not fix it - only a row can - so the override has to name each child.
  const css = read('src/renderer/src/styles.css')
  assert.match(
    css,
    /\.settings-pane \.field > input,\n\.settings-pane \.field > select \{\n  grid-column: 2; grid-row: 1 \/ span 2;/,
    'the shared single-control rule changed shape - recheck the two-control override against it'
  )
  assert.match(
    css,
    /\.settings-pane \.field\.field-stack > select \{ grid-row: 1; \}/,
    'the list and the id field can share a row again, which is the overlap'
  )
  assert.match(
    css,
    /\.settings-pane \.field\.field-stack > input \{ grid-row: 2; \}/,
    "the id field is back in the same row as the list"
  )
  assert.match(
    css,
    /\.settings-pane \.field\.field-stack \{ row-gap: 8px; \}/,
    'the two rows are touching: the gap is what a person reads as two controls'
  )
  assert.match(
    css,
    /\.settings-pane \.field\.field-stack > small \{ grid-column: 1; grid-row: 2; \}/,
    'the hint can drift into a cell the controls need, or leave the left column'
  )
  // The class has to be on the markup, or the override names nothing.
  assert.match(read('src/renderer/src/provider-settings.tsx'), /className="field field-stack"/)
})
