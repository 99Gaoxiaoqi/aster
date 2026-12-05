import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after } from 'node:test'
import test from 'node:test'

import { MediaTools, digestMatches, type ToolFetch } from '../src/main/media-tools'

const created: string[] = []
const scratch = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aster-media-tools-'))
  created.push(dir)
  return dir
}

after(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true })
})

test('digests compare case-insensitively and reject a different byte', () => {
  assert.equal(digestMatches('ABCDEF', 'abcdef'), true)
  assert.equal(digestMatches('abcdef', 'abcdee'), false)
})

test('an asset whose digest does not match its pinned release is not installed', async () => {
  const dir = scratch()
  const fetchImpl: ToolFetch = async () => ({
    ok: true,
    status: 200,
    body: new Response(new Uint8Array([1, 2, 3, 4])).body
  })
  const tools = new MediaTools({
    dir,
    fetch: fetchImpl,
    runVersion: async () => 'should not run',
    platform: 'win32',
    arch: 'x64'
  })
  await assert.rejects(tools.ensure(), /failed its release check/)
  assert.equal(existsSync(path.join(dir, 'yt-dlp.exe')), false, 'a mismatched binary must never be runnable')
  assert.equal(readdirSync(dir).filter((name) => name.endsWith('.download')).length, 0, 'the temp file is removed')
  assert.equal(tools.state().ready, false)
  assert.match(tools.state().error ?? '', /release check/)
})

test('a server error installs nothing and reports why', async () => {
  const dir = scratch()
  const tools = new MediaTools({
    dir,
    fetch: async () => ({ ok: false, status: 503, body: null }),
    runVersion: async () => 'x',
    platform: 'win32',
    arch: 'x64'
  })
  await assert.rejects(tools.ensure(), /503/)
  assert.equal(existsSync(path.join(dir, 'yt-dlp.exe')), false)
})
