/**
 * @kind regression
 *
 * Which coding-agent CLIs become engines. The decision is the whole feature: a command that is not
 * there must not become a menu row, and a command that is there but cannot answer `--version` is not
 * usable either. Both halves are driven with an injected PATH and an injected process, so the test
 * says nothing about what is installed on the machine that runs it.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import type { StoredWireMessage } from '../src/agent/chat-store'
import { latestUserPrompt, transcriptPrompt } from '../src/agent/engines/cli'
import {
  CLAUDE_ENGINE,
  CODEX_ENGINE
} from '../src/shared/engines'
import {
  CLAUDE_MODELS,
  detectCliEngines,
  findOnPath,
  forgetCliEngines,
  parseVersion
} from '../src/agent/cli-detect'

test('a command is found through PATH and PATHEXT, with .exe preferred to .cmd', () => {
  const found = findOnPath('claude', {
    env: { PATH: 'C:\\bin;D:\\tools', PATHEXT: '.COM;.EXE;.CMD' },
    platform: 'win32',
    exists: (path) => path === 'D:\\tools\\claude.exe' || path === 'D:\\tools\\claude.cmd'
  })
  assert.equal(found, 'D:\\tools\\claude.exe')
})

test('a command absent from every PATH entry is not found', () => {
  assert.equal(
    findOnPath('codex', {
      env: { PATH: 'C:\\bin' },
      platform: 'win32',
      exists: () => false
    }),
    null
  )
  assert.equal(
    findOnPath('claude', { env: { PATH: '/usr/bin:/usr/local/bin' }, platform: 'linux', exists: (path) => path === '/usr/local/bin/claude' }),
    '/usr/local/bin/claude'
  )
})

test('a version is read from the CLI output, and its absence is absence', () => {
  assert.equal(parseVersion('2.1.325 (Claude Code)'), '2.1.325')
  assert.equal(parseVersion('codex-cli 0.143.0'), '0.143.0')
  assert.equal(parseVersion('no version here'), null)
})

test('a mock binary on PATH becomes an available engine; a missing one stays out', async () => {
  forgetCliEngines()
  const launches = await detectCliEngines({
    env: { PATH: 'C:\\mock', PATHEXT: '.EXE' },
    platform: 'win32',
    exists: (path) => path === 'C:\\mock\\claude.exe',
    run: async (command) =>
      command === 'C:\\mock\\claude.exe'
        ? { ok: true, stdout: '2.1.325 (Claude Code)', stderr: '' }
        : { ok: false, stdout: '', stderr: 'missing' }
  })
  const claude = launches.find((entry) => entry.fact.id === CLAUDE_ENGINE)
  const codex = launches.find((entry) => entry.fact.id === CODEX_ENGINE)
  assert.equal(claude?.fact.available, true)
  assert.equal(claude?.fact.version, '2.1.325')
  assert.equal(claude?.command, 'C:\\mock\\claude.exe')
  assert.deepEqual(claude?.fact.models, CLAUDE_MODELS)
  assert.equal(codex?.fact.available, false, 'no codex on PATH means no Codex row')
  assert.equal(codex?.command, undefined)
})

test('a command that exists but cannot report a version is not offered as ready', async () => {
  forgetCliEngines()
  const launches = await detectCliEngines({
    env: { PATH: 'C:\\mock' },
    platform: 'win32',
    exists: (path) => path === 'C:\\mock\\claude.cmd',
    run: async () => ({ ok: false, stdout: '', stderr: 'no codex.exe under the install directory' })
  })
  const claude = launches.find((entry) => entry.fact.id === CLAUDE_ENGINE)
  assert.equal(claude?.fact.available, false)
  assert.equal(claude?.command, 'C:\\mock\\claude.cmd', 'the path is still known, so a later look can retry it')
})

test('a mock CLI on disk is executed and becomes an engine', async () => {
  const root = mkdtempSync(join(os.tmpdir(), 'aster-cli-'))
  try {
    const command = join(root, process.platform === 'win32' ? 'claude.cmd' : 'claude')
    writeFileSync(command, process.platform === 'win32' ? '@echo 9.9.9-mock\r\n' : '#!/bin/sh\necho 9.9.9-mock\n', {
      mode: 0o755
    })
    forgetCliEngines()
    const launches = await detectCliEngines({
      env: { PATH: root, ...(process.platform === 'win32' ? { PATHEXT: '.CMD' } : {}) },
      platform: process.platform
    })
    const claude = launches.find((entry) => entry.fact.id === CLAUDE_ENGINE)
    assert.equal(claude?.fact.available, true, 'the command was found, spawned and answered --version')
    assert.equal(claude?.fact.version, '9.9.9', 'the version is read from the mock command output')
  } finally {
    rmSync(root, { recursive: true, force: true })
    forgetCliEngines()
  }
})

test('a new CLI session is fed the transcript; a resumed one gets only the newest ask', () => {
  const history: StoredWireMessage[] = [
    { role: 'user', content: 'open the docs page' },
    { role: 'assistant', content: 'Reading it.', toolCalls: [{ id: 'c1', name: 'read_tab', arguments: '{}' }] },
    { role: 'tool', toolCallId: 'c1', content: 'Docs text' },
    { role: 'user', content: 'now summarise it' }
  ]
  const transcript = transcriptPrompt(history)
  assert.match(transcript, /USER:\nopen the docs page/)
  assert.match(transcript, /ASSISTANT:\nReading it\./)
  assert.match(transcript, /tool calls: read_tab/)
  assert.match(transcript, /TOOL RESULT:\nDocs text/)
  assert.equal(latestUserPrompt(history), 'now summarise it', 'resume already has the rest')
})

test('an image the CLI runner cannot carry is named as omitted, not silently counted', () => {
  const history: StoredWireMessage[] = [
    { role: 'user', content: 'what is in this screenshot?', images: [{ mediaType: 'image/png', data: 'AAAA' }] }
  ]
  for (const prompt of [transcriptPrompt(history), latestUserPrompt(history)]) {
    assert.match(prompt, /\[1 image\(s\) omitted/, 'the model is told the picture is not there')
    assert.match(prompt, /Do not describe their contents/, 'and what not to do about it')
    assert.doesNotMatch(prompt, /attached by the user/, 'the old phrasing implied it had received them')
  }
})
