/**
 * @kind regression
 *
 * The runner set the agent builds. Two facts matter to the menu: a CLI is only a row when a host can
 * actually run it (otherwise "ready" is a row whose `engines.get()` is empty), and an unavailable
 * command is never a row at all.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { buildEngineSet } from '../src/agent/engine'
import { CLAUDE_ENGINE, DIRECT_ENGINE, PI_ENGINE } from '../src/shared/engines'
import type { ProviderConfig } from '../src/shared/types'

const provider: ProviderConfig = {
  baseUrl: 'https://api.example.com/v1',
  apiKey: 'key',
  model: 'gpt-4.1-mini',
  protocol: 'openai-chat',
  supportsImages: true
}

const claudeFact = {
  fact: {
    id: CLAUDE_ENGINE,
    name: 'Claude Code',
    available: true,
    version: '2.1.325',
    models: [{ id: 'sonnet', name: 'Sonnet', effortLevels: [] }]
  },
  command: 'C:\\bin\\claude.exe'
}

const host = () => ({
  tools: [],
  allowedTools: () => [],
  setAllowedTools: () => undefined,
  call: async () => undefined,
  runtimeDirectory: 'C:\\tmp',
  bridgePath: 'C:\\tmp\\bridge.js',
  execPath: 'C:\\app.exe',
  platform: 'win32' as const
})

test('a CLI with no host is not advertised, because no engine could run it', async () => {
  const built = await buildEngineSet(provider, { available: false }, { cli: [claudeFact] })
  assert.deepEqual(built.catalog.map((engine) => engine.id), [PI_ENGINE, DIRECT_ENGINE])
  assert.equal(built.engines.has(CLAUDE_ENGINE), false)
  assert.equal(built.facts.cli, undefined, 'no detection facts means no CLI half of the catalog')
})

test('the same CLI is a runnable row once a host exists', async () => {
  const built = await buildEngineSet(provider, { available: false }, { cli: [claudeFact], cliHost: host() })
  const claude = built.catalog.find((engine) => engine.id === CLAUDE_ENGINE)
  assert.equal(claude?.state, 'ready')
  assert.equal(built.engines.has(CLAUDE_ENGINE), true)
})
