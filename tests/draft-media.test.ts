/**
 * @kind regression
 *
 * Composer image drafts on disk. Two things must stay true: a file written for a conversation is
 * readable back byte-for-byte, and nothing a draft file names can escape its folder - the path is
 * stored in renderer-controlled storage, so treating it as trusted would turn a draft JSON into a
 * file reader. Cleanup is one folder per conversation, which is what makes deleting a chat enough.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { clearDraftMedia, readDraftMedia, saveDraftMedia } from '../src/main/draft-media'

const CHAT = '7f3c2a10-9b2d-4a51-8c33-1f2e3d4a5b6c'
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]).toString('base64')

const withRoot = (run: (root: string) => void): void => {
  const root = mkdtempSync(join(os.tmpdir(), 'aster-draft-'))
  try {
    run(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('an image written to a conversation folder reads back unchanged', () => {
  withRoot((root) => {
    const path = saveDraftMedia(root, CHAT, { id: 'img-1', mediaType: 'image/png', data: PNG })
    assert.equal(existsSync(path), true)
    assert.ok(path.includes(CHAT), 'the file lives under its conversation')
    const read = readDraftMedia(root, path)
    assert.deepEqual(read, { mediaType: 'image/png', data: PNG })
  })
})

test('clearing a conversation removes its media, and clearing again is success', () => {
  withRoot((root) => {
    const path = saveDraftMedia(root, CHAT, { id: 'img-1', mediaType: 'image/png', data: PNG })
    assert.equal(clearDraftMedia(root, CHAT), true)
    assert.equal(existsSync(path), false)
    assert.equal(readDraftMedia(root, path), null, 'a cleaned-up draft is absent, not an error')
    assert.equal(clearDraftMedia(root, CHAT), true)
  })
})

test('an id that could escape the folder is refused, and so is a path outside the root', () => {
  withRoot((root) => {
    assert.throws(() => saveDraftMedia(root, '..\\outside', { id: 'a', mediaType: 'image/png', data: PNG }))
    assert.throws(() => saveDraftMedia(root, CHAT, { id: '../escape', mediaType: 'image/png', data: PNG }))
    assert.throws(() => readDraftMedia(root, join(root, '..', 'x.png')), 'a draft cannot read out of its folder')
    const nested = join(root, 'elsewhere', 'x.png')
    assert.equal(readDraftMedia(root, nested), null, 'a path inside the root that does not exist is absent')
  })
})

test('a non-image type or non-base64 payload is refused before anything is written', () => {
  withRoot((root) => {
    assert.throws(() => saveDraftMedia(root, CHAT, { id: 'a', mediaType: 'text/html', data: PNG }))
    assert.throws(() => saveDraftMedia(root, CHAT, { id: 'a', mediaType: 'image/png', data: '<script>' }))
    assert.throws(() => saveDraftMedia(root, CHAT, { id: 'a', mediaType: 'image/png', data: '' }))
  })
})

test('a file that is not an image is refused even inside the root', () => {
  withRoot((root) => {
    const folder = join(root, CHAT)
    const path = saveDraftMedia(root, CHAT, { id: 'img-1', mediaType: 'image/png', data: PNG })
    writeFileSync(join(folder, 'notes.txt'), 'hello')
    assert.throws(() => readDraftMedia(root, join(folder, 'notes.txt')))
    assert.ok(existsSync(path))
  })
})
