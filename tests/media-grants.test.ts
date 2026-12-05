import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { after } from 'node:test'
import test from 'node:test'

import {
  MediaGrantStore,
  coversAll,
  inside,
  rememberableRisk,
  tooWide,
  withGrants
} from '../src/main/media-grants'

const created: string[] = []
const scratch = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'aster-media-grants-'))
  created.push(dir)
  return dir
}

after(() => {
  for (const dir of created) rmSync(dir, { recursive: true, force: true })
})

test('an unsandboxed grant is per program, not per command', () => {
  const grants = withGrants({ programs: [], folders: [] }, [{ kind: 'unsandboxed', detail: 'yt-dlp' }])
  assert.deepEqual(grants.programs, ['yt-dlp'])
  assert.equal(coversAll([{ kind: 'unsandboxed', detail: 'yt-dlp' }], grants), true)
  assert.equal(coversAll([{ kind: 'unsandboxed', detail: 'ffmpeg' }], grants), false)
})

test('a folder grant covers files inside it and nothing beside it', () => {
  const root = scratch()
  const movies = path.join(root, 'Movies')
  const documents = path.join(root, 'Documents')
  const grants = withGrants({ programs: [], folders: [] }, [{ kind: 'outside', detail: path.join(movies, 'x.mp4') }])
  assert.equal(grants.folders.length, 1)
  assert.equal(grants.folders[0], movies)
  assert.equal(inside(movies, path.join(movies, 'nested', 'y.mp4')), true)
  assert.equal(inside(movies, documents), false)
  assert.equal(
    coversAll([{ kind: 'outside', detail: path.join(movies, 'nested', 'z.mp4'), folder: path.join(movies, 'nested') }], grants),
    true
  )
})

test('a wider folder grant replaces the narrower ones it contains', () => {
  const root = scratch()
  const movies = path.join(root, 'Movies')
  const nested = path.join(movies, '2026')
  const grants = withGrants({ programs: [], folders: [nested] }, [{ kind: 'outside', detail: path.join(movies, 'a.mp4') }])
  assert.deepEqual(grants.folders, [movies])
})

test('a drive root or the home folder is never rememberable', () => {
  const home = path.join(scratch(), 'home')
  assert.equal(tooWide(home, home), true)
  assert.equal(tooWide(path.parse(home).root, home), true)
  assert.equal(rememberableRisk({ kind: 'outside', detail: path.join(home, 'Movies', 'a.mp4') }, home), true)
  assert.equal(
    rememberableRisk({ kind: 'outside', detail: path.join(path.dirname(home), 'Elsewhere', 'a.mp4') }, home),
    true
  )
})

test('grants survive a reload; forgetting one asks again', () => {
  const file = path.join(scratch(), 'media-grants.json')
  const first = new MediaGrantStore(file)
  first.remember([
    { kind: 'unsandboxed', detail: 'yt-dlp' },
    { kind: 'outside', detail: path.join(scratch(), 'Movies', 'a.mp4') }
  ])
  const second = new MediaGrantStore(file)
  assert.equal(second.covers([{ kind: 'unsandboxed', detail: 'yt-dlp' }]), true)
  assert.equal(second.get().folders.length, 1)
  second.forgetProgram('yt-dlp')
  assert.equal(new MediaGrantStore(file).covers([{ kind: 'unsandboxed', detail: 'yt-dlp' }]), false)
})
