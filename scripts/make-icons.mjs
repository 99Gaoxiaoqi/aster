/**
 * Build the application icon from the SVG sources in `build/`.
 *
 * Sources: `build/icon-light.svg` and `build/icon-dark.svg`. Outputs: `build/icon.png` (512, light),
 * `build/icon-dark.png` (512, dark), and `build/icon.ico` with 16/32/48/64/128/256 entries for
 * electron-builder.
 *
 * Why resvg-js: the input is SVG and the only thing needed is a faithful raster at exact sizes. resvg
 * renders SVG directly; sharp would drag in libvips for a job that never touches raster input. pngjs is
 * only here to decode resvg's PNG into RGBA so the ICO can store ordinary 32-bit BMP entries, which
 * every Windows shell version understands. The 256 entry is PNG-compressed, the standard modern form.
 *
 * Run with `npm run icons`.
 */
import { readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { Resvg } from '@resvg/resvg-js'
import { PNG } from 'pngjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const BUILD = path.join(ROOT, 'build')
const ICO_SIZES = [16, 32, 48, 64, 128, 256]

const raster = (svg, size) =>
  new Resvg(svg, { fitTo: { mode: 'width', value: size } }).render() // width===height for every source

const pngFor = (svg, size) => raster(svg, size).asPng()

/** One 32-bit BGRA DIB plus its AND mask, the form ICO entries used before PNG entries existed. */
const dibEntry = (pngBuffer) => {
  const image = PNG.sync.read(pngBuffer)
  const { width, height, data } = image
  if (width !== height) throw new Error(`icon raster is ${width}x${height}; ICO requires a square`)

  const header = Buffer.alloc(40)
  header.writeUInt32LE(40, 0) // biSize
  header.writeInt32LE(width, 4)
  header.writeInt32LE(height * 2, 8) // XOR bitmap + AND mask
  header.writeUInt16LE(1, 12) // biPlanes
  header.writeUInt16LE(32, 14) // biBitCount
  header.writeUInt32LE(0, 16) // BI_RGB
  header.writeUInt32LE(width * height * 4, 20) // biSizeImage

  // ICO pixel rows are bottom-up, and DIB colour order is BGRA rather than PNG's RGBA.
  const xor = Buffer.alloc(width * height * 4)
  for (let y = 0; y < height; y += 1) {
    const sourceRow = (height - 1 - y) * width * 4
    const targetRow = y * width * 4
    for (let x = 0; x < width; x += 1) {
      const s = sourceRow + x * 4
      const t = targetRow + x * 4
      xor[t] = data[s + 2]
      xor[t + 1] = data[s + 1]
      xor[t + 2] = data[s]
      xor[t + 3] = data[s + 3]
    }
  }

  // All-zero means "opaque"; the alpha channel already carries the shape.
  const maskStride = Math.ceil(width / 32) * 4
  const mask = Buffer.alloc(maskStride * height)

  return Buffer.concat([header, xor, mask])
}

const buildIco = (svg) => {
  const entries = ICO_SIZES.map((size) => {
    const png = pngFor(svg, size)
    // Windows accepts PNG-compressed entries from Vista on; 256 is the size where that is the norm.
    return { size, bytes: size === 256 ? png : dibEntry(png) }
  })

  const directory = Buffer.alloc(6 + entries.length * 16)
  directory.writeUInt16LE(0, 0) // reserved
  directory.writeUInt16LE(1, 2) // type: icon
  directory.writeUInt16LE(entries.length, 4)

  let offset = directory.length
  entries.forEach((entry, index) => {
    const at = 6 + index * 16
    directory.writeUInt8(entry.size === 256 ? 0 : entry.size, at) // 0 means 256
    directory.writeUInt8(entry.size === 256 ? 0 : entry.size, at + 1)
    directory.writeUInt8(0, at + 2) // palette size
    directory.writeUInt8(0, at + 3) // reserved
    directory.writeUInt16LE(1, at + 4) // planes
    directory.writeUInt16LE(32, at + 6) // bits per pixel
    directory.writeUInt32LE(entry.bytes.length, at + 8)
    directory.writeUInt32LE(offset, at + 12)
    offset += entry.bytes.length
  })

  return Buffer.concat([directory, ...entries.map((entry) => entry.bytes)])
}

const light = readFileSync(path.join(BUILD, 'icon-light.svg'), 'utf8')
const dark = readFileSync(path.join(BUILD, 'icon-dark.svg'), 'utf8')

writeFileSync(path.join(BUILD, 'icon.png'), pngFor(light, 512))
writeFileSync(path.join(BUILD, 'icon-dark.png'), pngFor(dark, 512))
const ico = buildIco(light)
writeFileSync(path.join(BUILD, 'icon.ico'), ico)

console.log(`icon.png       512x512  ${readFileSync(path.join(BUILD, 'icon.png')).length} bytes`)
console.log(`icon-dark.png  512x512  ${readFileSync(path.join(BUILD, 'icon-dark.png')).length} bytes`)
console.log(`icon.ico       ${ICO_SIZES.join('/')}  ${ico.length} bytes`)
