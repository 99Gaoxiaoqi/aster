/**
 * The images a composer draft holds, on disk instead of in one renderer's memory.
 *
 * A draft used to keep image bytes only in renderer memory, so a reload lost every attachment. The
 * bytes now live under `<userData>/draft-media/<chatId>/` and the draft keeps the path. Two rules
 * carry the safety: a chat id must be one Aster generated (or `new`), and a path read back must
 * still resolve under the root - a draft file is user-editable, and "read whatever path this JSON
 * names" is a file disclosure waiting to happen.
 *
 * The directory is per conversation on purpose: deleting a conversation deletes one folder, no scan
 * of unrelated drafts, and a `new` draft that is never sent keeps its own folder until it becomes a
 * chat (or the app is cleaned).
 */
import { mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { extname, join, resolve, sep } from 'node:path'

export const DRAFT_MEDIA_ROOT = 'draft-media'

const CHAT_ID = /^(?:new|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i
const IMAGE_ID = /^[A-Za-z0-9_-]{1,64}$/

const EXTENSIONS: Readonly<Record<string, string>> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif'
}

const MEDIA_TYPES: Readonly<Record<string, string>> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif'
}

export interface DraftMediaFile {
  mediaType: string
  data: string
}

const folderFor = (root: string, chatId: string): string => {
  if (!CHAT_ID.test(chatId)) throw new Error('That conversation id cannot own draft media.')
  return join(root, chatId)
}

const inside = (root: string, path: string): boolean => {
  const base = resolve(root)
  const target = resolve(path)
  return target === base || target.startsWith(`${base}${sep}`)
}

/**
 * Whether the *resolved* path is still under the *resolved* folder. A junction/symlink inside the
 * chat folder can point anywhere while its lexical path looks contained; `realpath` is what sees
 * the difference. Null means the root or file does not exist (a cleaned-up draft, not an attack).
 */
const insideResolved = (folder: string, path: string): boolean | null => {
  try {
    const base = realpathSync(folder)
    const target = realpathSync(path)
    return target === base || target.startsWith(`${base}${sep}`)
  } catch {
    return null
  }
}

/**
 * Write one attachment and answer its path. The path is absolute and already inside the root; the
 * draft stores exactly this string.
 */
export const saveDraftMedia = (
  root: string,
  chatId: string,
  image: { id: string; mediaType: string; data: string }
): string => {
  const extension = EXTENSIONS[image.mediaType.toLowerCase()]
  if (extension === undefined) throw new Error(`Unsupported image type: ${image.mediaType}`)
  if (!IMAGE_ID.test(image.id)) throw new Error('That draft image id is not usable as a file name.')
  if (!/^[A-Za-z0-9+/=\r\n]+$/.test(image.data) || image.data.trim() === '') {
    throw new Error('The draft image is not base64 data.')
  }
  const folder = folderFor(root, chatId)
  mkdirSync(folder, { recursive: true })
  const file = join(folder, `${image.id}.${extension}`)
  writeFileSync(file, Buffer.from(image.data, 'base64'), { mode: 0o600 })
  return file
}

/**
 * Read an attachment back. The caller names the conversation it is restoring, and the path must
 * resolve under that conversation's folder - both lexically and after following links. A draft file
 * is user-editable, so "read whatever path this JSON names, if it looks inside the root" is a file
 * disclosure: a symlinked `.png` inside the folder would pass the lexical check and read outside.
 */
export const readDraftMedia = (root: string, chatId: string, path: string): DraftMediaFile | null => {
  const folder = folderFor(root, chatId)
  if (!inside(folder, path)) throw new Error('That path is not a draft image for this conversation.')
  const extension = extname(path).replace(/^\./, '').toLowerCase()
  const mediaType = MEDIA_TYPES[extension]
  if (mediaType === undefined) throw new Error('That draft file is not an image.')
  const resolvedInside = insideResolved(folder, path)
  if (resolvedInside === null) return null
  if (!resolvedInside) throw new Error('That draft file resolves outside its conversation folder.')
  try {
    return { mediaType, data: readFileSync(path).toString('base64') }
  } catch {
    // The media of a draft that was cleaned up is gone, not an error the panel must show.
    return null
  }
}

/** Remove one conversation's attachments. Missing is success: the desired end state is absent. */
export const clearDraftMedia = (root: string, chatId: string): boolean => {
  rmSync(folderFor(root, chatId), { recursive: true, force: true })
  return true
}
