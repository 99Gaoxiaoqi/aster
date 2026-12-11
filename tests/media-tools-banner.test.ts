/**
 * @kind regression
 *
 * The line that says "the download tools are being installed right now".
 *
 * Reading behind it: a first video download installed three programs serially and said nothing for 39 s; the
 * only thing the person saw was a button that did not respond. Main was already publishing the progress - the
 * renderer dropped the event. So the cases below are about the three answers that matter, and about the event
 * actually being consumed.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import type { MediaToolsState } from '../src/shared/media.js'
import { mediaToolsText } from '../src/renderer/src/media-tools-text.js'

const root = process.env.ASTER_REPO_ROOT ?? process.cwd()
const say = (key: string, vars: Record<string, string>): string => `${key}|${JSON.stringify(vars)}`
const state = (patch: Partial<MediaToolsState> = {}): MediaToolsState => ({
  ready: false,
  installing: null,
  versions: {},
  ...patch
})

test('an install in progress says which tool and how far', () => {
  const text = mediaToolsText(state({ installing: { tool: 'yt-dlp', received: 512, total: 1024 } }), say)
  assert.equal(text, 'mediaTools.preparing|{"tool":"yt-dlp","progress":"50%"}')
})

// A server that sends no content-length must not produce "0%" forever: that reads as stuck, which is the exact
// impression this line exists to remove.
test('an unknown total says bytes, not a percentage that never moves', () => {
  const text = mediaToolsText(state({ installing: { tool: 'ffmpeg', received: 4096, total: 0 } }), say)
  assert.equal(text, 'mediaTools.preparing|{"tool":"ffmpeg","progress":"4 KB"}')
})

test('a failure says why, and that retrying is the way forward', () => {
  const text = mediaToolsText(state({ error: 'getaddrinfo ENOTFOUND' }), say)
  assert.equal(text, 'mediaTools.failed|{"reason":"getaddrinfo ENOTFOUND"}')
})

// The quiet case, and the one that makes W3 true: once the tools are there, the second download says nothing.
test('ready means silence', () => {
  assert.equal(mediaToolsText(state({ ready: true }), say), null)
  // Even a stale error string must not resurrect the line after a successful install.
  assert.equal(mediaToolsText(state({ ready: true, error: 'old failure' }), say), null)
})

test('nothing has been reported yet means silence, not an empty bar', () => {
  assert.equal(mediaToolsText(null, say), null)
  assert.equal(mediaToolsText(state(), say), null)
})

// A progress tick during an install outranks an older error: the retry is under way.
test('an install in progress outranks the error that came before it', () => {
  const text = mediaToolsText(state({ error: 'previous attempt failed', installing: { tool: 'ffprobe', received: 1, total: 2 } }), say)
  assert.match(text ?? '', /^mediaTools\.preparing/)
})

/**
 * The half a unit test cannot see: the renderer has to consume the event at all.
 *
 * Before this change `rg 'media-tools' src/renderer` found nothing - the event existed in `shared/types.ts`
 * and had no consumer. This check states the consumer in source, and the control below proves it can fail.
 */
export const bannerWiringProblems = (source: string): string[] => {
  const problems: string[] = []
  if (!/event\.type !== 'media-tools'/.test(source) && !/event\.type === 'media-tools'/.test(source)) {
    problems.push('the renderer never matches the media-tools event')
  }
  if (!/window\.aster\.media\s*\.\s*tools\(\)/.test(source)) {
    problems.push('the banner never reads the current state, so an install started before it mounted is invisible')
  }
  return problems
}

const banner = readFileSync(join(root, 'src/renderer/src/media-tools-banner.tsx'), 'utf8')

test('the banner subscribes to the event and reads the current state once', () => {
  assert.deepEqual(bannerWiringProblems(banner), [])
})

test('the check can see a banner that listens to nothing', () => {
  const stripped = banner.replace(/event\.type !== 'media-tools'/, 'event.type !== "unused"').replace(/window\.aster\.media\s*\.\s*tools\(\)/, 'Promise.resolve(null)')
  assert.deepEqual(bannerWiringProblems(stripped), [
    'the renderer never matches the media-tools event',
    'the banner never reads the current state, so an install started before it mounted is invisible'
  ])
})

test('the banner is mounted where the page cannot cover it', () => {
  const app = readFileSync(join(root, 'src/renderer/src/App.tsx'), 'utf8')
  assert.match(app, /<MediaToolsBanner \/>/)
  // Inside the page area, above the native page view - the same shelf as the CPU line.
  const cpu = app.indexOf('<CpuBanner />')
  const media = app.indexOf('<MediaToolsBanner />')
  assert.ok(cpu !== -1 && media > cpu, 'the two banners share the shelf above the page')
})
