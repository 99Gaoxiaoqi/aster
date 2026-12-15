import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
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

test('callers cannot omit the media need at compile time', () => {
  const tools = new MediaTools({
    dir: scratch(),
    fetch: async () => ({ ok: false, status: 503, body: null }),
    runVersion: async () => 'x',
    platform: 'win32',
    arch: 'x64'
  })
  // @ts-expect-error `need` is required; restoring a default makes this directive unused.
  const callWithoutNeed = (): Promise<void> => tools.ensure()
  assert.equal(typeof callWithoutNeed, 'function')
  assert.equal(MediaTools.prototype.ensure.length, 1, 'the method must not have a defaulted parameter')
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
  await assert.rejects(tools.ensure('transcode'), /failed its release check/)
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
  await assert.rejects(tools.ensure('transcode'), /503/)
  assert.equal(existsSync(path.join(dir, 'yt-dlp.exe')), false)
})

test('a core install fetches the downloader and leaves the transcoder for when it is needed', async () => {
  const dir = scratch()
  const fetched: string[] = []
  const fetchImpl: ToolFetch = async (url) => {
    fetched.push(url)
    return { ok: true, status: 200, body: new Response(new Uint8Array([1, 2, 3, 4])).body }
  }
  const tools = new MediaTools({
    dir,
    fetch: fetchImpl,
    runVersion: async () => 'should not run',
    platform: 'win32',
    arch: 'x64'
  })
  // Every asset fails its digest, which is enough here: the question is how many assets were asked for.
  await assert.rejects(tools.ensure('core'))
  assert.equal(new Set(fetched).size, 1, 'a core install must ask for one asset, not three')
  assert.match(fetched[0], /yt-dlp/)

  fetched.length = 0
  await assert.rejects(tools.ensure('transcode'))
  // A failing asset is retried, so total requests are higher than the number of distinct assets.
  assert.equal(new Set(fetched).size, 3, 'a transcode install asks for all three')
})

test('a transcode install after a core one does not download the downloader again', async () => {
  const dir = scratch()
  const fetched: string[] = []
  const fetchImpl: ToolFetch = async (url) => {
    fetched.push(url)
    return { ok: true, status: 200, body: new Response(new Uint8Array([1, 2, 3, 4])).body }
  }
  const tools = new MediaTools({
    dir,
    fetch: fetchImpl,
    runVersion: async () => '1.0.0',
    platform: 'win32',
    arch: 'x64'
  })
  // Stand in for a completed core install: the file exists, so nothing should reach for it again.
  writeFileSync(tools.path('yt-dlp'), 'already here')
  await tools.ensure('core')
  assert.equal(fetched.length, 0, 'a satisfied core install must fetch nothing')

  await tools.ensure('transcode').catch(() => undefined)
  const asked = new Set(fetched)
  assert.equal(asked.has('yt-dlp'), false, 'yt-dlp was asked for twice')
  assert.equal(asked.size, 2, 'only ffmpeg and ffprobe should be fetched')
})
