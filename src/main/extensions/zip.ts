/**
 * A zip archive read in-process, because Windows has no `unzip` and macOS keeps one in /usr/bin
 * that is not ours to depend on.
 *
 * Only the shapes extension packages actually use: stored and deflated entries, zip64 for the large
 * ones, read from the central directory (whose sizes stay right even when a local header defers them
 * to a data descriptor). Names are kept inside the destination: `..` parts, a leading `/` and a drive
 * letter are dropped, so an archive cannot write outside the folder it is being unpacked into.
 * Symlinks are skipped - an extension has no use for one, and one could point out of the folder.
 * Every entry's size and CRC are checked: a damaged or oversized entry fails here instead of being
 * installed.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { isAbsolute, join, relative } from 'node:path'
import { crc32, inflateRawSync } from 'node:zlib'

export interface ZipEntry {
  name: string
  method: number
  compressedSize: number
  size: number
  crc: number
  /** Where its local header starts. */
  offset: number
  symlink: boolean
}

/** More entries than an extension has: a package that claims to is not one, and walking it is work. */
const MAX_ENTRIES = 5000

const END_OF_CENTRAL = 0x06054b50
const ZIP64_LOCATOR = 0x07064b50
const ZIP64_END_OF_CENTRAL = 0x06064b50
const CENTRAL = 0x02014b50
const LOCAL = 0x04034b50

/**
 * A path a zip may write to: `/`-separated, relative, no `.`/`..`/empty parts, or '' for none.
 *
 * Backslashes become separators first: archives made on Windows store them that way, and a name that
 * is not split on them would look like one harmless file name.
 */
export const safeName = (name: string): string =>
  name
    .replace(/\\/g, '/')
    .replace(/^[a-z]:/i, '')
    .split('/')
    .filter((part) => part !== '' && part !== '.' && part !== '..')
    .join('/')

/** The archive's entries, from its central directory. Throws on anything it does not understand. */
export const readEntries = (zip: Buffer): ZipEntry[] => {
  // The end record is the last thing in the file, after a comment of up to 64 KB.
  let end = -1
  for (let at = zip.length - 22; at >= Math.max(0, zip.length - 22 - 0xffff); at--) {
    if (zip.readUInt32LE(at) === END_OF_CENTRAL) {
      end = at
      break
    }
  }
  if (end < 0) throw new Error('not a zip archive')
  let count = zip.readUInt16LE(end + 10)
  if (count > MAX_ENTRIES) throw new Error(`too many entries (${count})`)
  let size = zip.readUInt32LE(end + 12)
  let start = zip.readUInt32LE(end + 16)
  let directory = end
  const locator = end - 20
  if (locator >= 0 && zip.readUInt32LE(locator) === ZIP64_LOCATOR) {
    const at = Number(zip.readBigUInt64LE(locator + 8))
    if (at + 56 <= zip.length && zip.readUInt32LE(at) === ZIP64_END_OF_CENTRAL) {
      count = Number(zip.readBigUInt64LE(at + 32))
      size = Number(zip.readBigUInt64LE(at + 40))
      start = Number(zip.readBigUInt64LE(at + 48))
      directory = at
    }
  }
  // Data in front of the archive (a self-extractor's) that its offsets do not count: the directory
  // sits right before the end record, so the difference is how much.
  const shift = start + 4 <= zip.length && zip.readUInt32LE(start) === CENTRAL ? 0 : directory - size - start
  const entries: ZipEntry[] = []
  let at = start + shift
  for (let index = 0; index < count; index++) {
    if (at + 46 > zip.length || zip.readUInt32LE(at) !== CENTRAL) throw new Error('damaged zip archive')
    const flags = zip.readUInt16LE(at + 8)
    const nameLength = zip.readUInt16LE(at + 28)
    const extraLength = zip.readUInt16LE(at + 30)
    const commentLength = zip.readUInt16LE(at + 32)
    const mode = zip.readUInt32LE(at + 38) >>> 16
    const entry: ZipEntry = {
      // Bit 11 says the name is UTF-8; otherwise it is the old DOS code page, ASCII for packages.
      name: zip.toString(flags & 0x800 ? 'utf8' : 'latin1', at + 46, at + 46 + nameLength),
      method: zip.readUInt16LE(at + 10),
      crc: zip.readUInt32LE(at + 16),
      compressedSize: zip.readUInt32LE(at + 20),
      size: zip.readUInt32LE(at + 24),
      offset: zip.readUInt32LE(at + 42),
      symlink: (mode & 0o170000) === 0o120000
    }
    if (flags & 1) throw new Error(`${entry.name} is encrypted`)
    readZip64(zip.subarray(at + 46 + nameLength, at + 46 + nameLength + extraLength), entry)
    entry.offset += shift
    entries.push(entry)
    at += 46 + nameLength + extraLength + commentLength
  }
  return entries
}

/** Zip64's extra field: the 64-bit values of those that did not fit, in this order. */
const readZip64 = (extra: Buffer, entry: ZipEntry): void => {
  for (let at = 0; at + 4 <= extra.length; ) {
    const id = extra.readUInt16LE(at)
    const length = extra.readUInt16LE(at + 2)
    if (id === 0x0001) {
      let cursor = at + 4
      const next = (): number | undefined => {
        const value = cursor + 8 <= at + 4 + length ? Number(extra.readBigUInt64LE(cursor)) : undefined
        cursor += 8
        return value
      }
      if (entry.size === 0xffffffff) entry.size = next() ?? entry.size
      if (entry.compressedSize === 0xffffffff) entry.compressedSize = next() ?? entry.compressedSize
      if (entry.offset === 0xffffffff) entry.offset = next() ?? entry.offset
      return
    }
    at += 4 + length
  }
}

/** An entry's bytes, inflated and checked against its declared size and CRC. */
export const entryData = (zip: Buffer, entry: ZipEntry): Buffer => {
  const at = entry.offset
  if (at + 30 > zip.length || zip.readUInt32LE(at) !== LOCAL) throw new Error(`damaged zip entry ${entry.name}`)
  const from = at + 30 + zip.readUInt16LE(at + 26) + zip.readUInt16LE(at + 28)
  const raw = zip.subarray(from, from + entry.compressedSize)
  if (raw.length !== entry.compressedSize) throw new Error(`truncated zip entry ${entry.name}`)
  let data: Buffer
  if (entry.method === 0) data = raw
  else if (entry.method === 8) {
    // Never more than it says it holds: a zip bomb fails here instead of filling the disk.
    data = entry.size > 0 ? inflateRawSync(raw, { maxOutputLength: entry.size }) : Buffer.alloc(0)
  } else throw new Error(`${entry.name}: unsupported compression (${entry.method})`)
  if (data.length !== entry.size || crc32(data) !== entry.crc) throw new Error(`damaged zip entry ${entry.name}`)
  return data
}

/** Unpack the archive into `dest`. Returns the names it wrote, as stored in the archive. */
export const extractZip = async (zip: Buffer, dest: string): Promise<string[]> => {
  const written: string[] = []
  for (const entry of readEntries(zip)) {
    const name = safeName(entry.name)
    if (name === '') continue
    const target = join(dest, ...name.split('/'))
    const rel = relative(dest, target)
    if (rel === '' || rel.startsWith('..') || isAbsolute(rel)) continue
    if (entry.name.endsWith('/') || entry.name.endsWith('\\')) {
      await mkdir(target, { recursive: true })
      continue
    }
    if (entry.symlink) continue
    await mkdir(join(target, '..'), { recursive: true })
    await writeFile(target, entryData(zip, entry))
    written.push(entry.name)
  }
  return written
}
