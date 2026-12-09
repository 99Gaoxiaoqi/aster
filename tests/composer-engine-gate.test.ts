/**
 * @kind behavior
 *
 * "Can a run start?" is a question about engines, not about the built-in provider.
 *
 * A CLI engine on this machine is ready with no key and no model typed into settings. The composer
 * used to ask `agent.configured` (base URL + key + model), so it disabled sending for exactly the
 * person who had a working runner: they could type, press Enter, and nothing happened. `canStartRun`
 * asks the catalog that same question the menu answers. `configured` keeps its own meaning.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import { CLAUDE_ENGINE, canStartRun, engineCatalog } from '../src/shared/engines'

const cliOnly = engineCatalog({
  model: '',
  hasKey: false,
  supportsImages: false,
  piAvailable: false,
  cli: [
    {
      id: CLAUDE_ENGINE,
      name: 'Claude Code',
      available: true,
      version: '2.1.325',
      models: [{ id: 'sonnet', name: 'Sonnet', effortLevels: [] }]
    }
  ]
})

const nothing = engineCatalog({ model: '', hasKey: false, supportsImages: false, piAvailable: false })
const configured = engineCatalog({ model: 'gpt-4.1-mini', hasKey: true, supportsImages: true, piAvailable: true })

test('a CLI-only catalog can start a run even though the built-in provider is not configured', () => {
  assert.equal(canStartRun(cliOnly), true, 'an installed CLI was treated as unable to run')
  assert.equal(
    cliOnly.some((engine) => engine.id === CLAUDE_ENGINE && engine.state === 'ready'),
    true,
    'the fixture no longer describes a ready CLI, so the case above proves nothing'
  )
})

test('no usable engine at all cannot start a run', () => {
  assert.equal(canStartRun(nothing), false)
  assert.equal(canStartRun([]), false, 'an empty catalog is not a promise that something will appear')
  assert.equal(canStartRun(undefined), false, 'state that has not arrived yet must not enable the composer')
})

test('a configured built-in provider can still start a run', () => {
  assert.equal(canStartRun(configured), true)
})

/**
 * The panel is the consumer, and the failure this card is about lives in its three gates. These read
 * the source because the component needs a browser store and an IPC bridge to render; the decision
 * itself is covered above by `canStartRun`.
 */
test('the composer gates ask canStartRun and never agent.configured', () => {
  const root = process.env.ASTER_REPO_ROOT ?? ''
  assert.notEqual(root, '', 'ASTER_REPO_ROOT is required for the wiring assertion')
  const source = readFileSync(path.join(root, 'src/renderer/src/agent-panel.tsx'), 'utf8')

  assert.match(source, /const canRun = canStartRun\(agent\.engines\)/, 'the panel no longer derives canRun from the catalog')
  assert.equal(
    source.includes('agent.configured'),
    false,
    'the composer gates read the provider fact again; a CLI-only user will be told they cannot send'
  )
  // Four readers, three decisions: the send button asks twice (disabled + the reason shown on hover).
  const gates = source.match(/!canRun/g) ?? []
  assert.equal(gates.length, 4, `expected run start, send disabled, its disabled reason and the run card; found ${gates.length}`)
  assert.match(
    source,
    /placeholder=\{canRun \? t\('agent\.composer'\) : t\('agent\.composerNoEngine'\)\}/,
    'the placeholder no longer names the missing engine instead of a missing model'
  )
  assert.match(source, /t\('agent\.connectNone'\)/, 'the disabled reason lost the copy that names both ways to get an engine')
})
