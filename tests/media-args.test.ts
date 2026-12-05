import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after } from 'node:test'
import test from 'node:test'

import { reviewCommand } from '../src/main/media-args'

const created: string[] = []
const scratch = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aster-media-args-'))
  created.push(dir)
  return dir
}

after(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true })
})

test('every run is at least an unsandboxed run', () => {
  const review = reviewCommand('ffprobe', ['-show_format', 'file.mp4'], scratch())
  assert.deepEqual(review.risks, [{ kind: 'unsandboxed', detail: 'ffprobe' }])
  assert.equal(review.refused, undefined)
})

test('yt-dlp options that run another program are refused, not offered', () => {
  for (const option of ['--exec', '--downloader', '--plugin-dirs', '--config-locations', '--alias']) {
    const review = reviewCommand('yt-dlp', [option, 'sh'], scratch())
    assert.match(review.refused ?? '', /does not allow/, `${option} must be refused`)
  }
})

test('writing outside Downloads is named as a folder risk', () => {
  const downloads = scratch()
  const outside = path.join(scratch(), 'Movies')
  const review = reviewCommand('yt-dlp', ['-P', `home:${outside}`, 'https://example/v'], downloads)
  assert.deepEqual(review.risks, [
    { kind: 'unsandboxed', detail: 'yt-dlp' },
    { kind: 'outside', detail: outside, folder: outside }
  ])
  const inside = reviewCommand('yt-dlp', ['-P', downloads, 'https://example/v'], downloads)
  assert.equal(inside.risks.length, 1)
})

test('ffprobe writing its report outside Downloads needs a card, and ffmpeg refuses a network output', () => {
  const downloads = scratch()
  const report = path.join(scratch(), 'report.json')
  const review = reviewCommand('ffprobe', ['-show_streams', '-o', report, 'in.mp4'], downloads)
  assert.equal(review.risks.some((risk) => risk.kind === 'outside' && risk.folder === path.dirname(report)), true)
  assert.match(reviewCommand('ffmpeg', ['-i', 'in.mp4', 'https://example/out.mp4'], downloads).refused ?? '', /network/)
})

test('an ffmpeg output outside Downloads needs a card; a filter that writes a file is refused', () => {
  const downloads = scratch()
  const output = path.join(scratch(), 'out.mp4')
  const review = reviewCommand('ffmpeg', ['-i', 'in.mp4', output], downloads)
  assert.equal(review.risks.some((risk) => risk.kind === 'outside' && risk.folder === path.dirname(output)), true)
  assert.match(reviewCommand('ffmpeg', ['-vf', 'drawtext=file=/etc/passwd', 'out.mp4'], downloads).refused ?? '', /does not allow/)
  assert.equal(reviewCommand('ffmpeg', ['-i', 'in.mp4', 'out.mp4'], downloads).risks.length, 1)
})
