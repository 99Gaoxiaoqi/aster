/**
 * @kind regression
 *
 * The icon cache has four rules, and each of them was a decision rather than a detail:
 *
 *   content addressing   one file per distinct image, so ten origins declaring the same icon cost one
 *                        download and one file - and a site that changes its icon never overwrites a
 *                        name a renderer is still caching;
 *   an unchanged source   costs no request, which is the case on every reload;
 *   two limits           origins and bytes, oldest first, with a file deleted only when nothing names
 *                        it any more;
 *   nothing trusted      a page decides what it declares, so the page url, the declaration and the
 *                        bytes are all checked before anything is written or served.
 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import os from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  FaviconStore,
  decodeDataIcon,
  iconKey,
  iconUrl,
  originOf,
  pickIcon,
  sniffIcon,
  type IconBytes
} from '../src/main/favicon-store'

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d])
const OTHER_PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x12, 0x34, 0x56, 0x78])
const ICO = Buffer.from([0x00, 0x00, 0x01, 0x00, 0x01, 0x00])

const pngData = (bytes: Buffer): string => `data:image/png;base64,${bytes.toString('base64')}`

const withStore = async (
  options: ConstructorParameters<typeof FaviconStore>[1],
  run: (store: FaviconStore, dir: string) => Promise<void>
): Promise<void> => {
  const dir = mkdtempSync(join(os.tmpdir(), 'aster-favicons-'))
  try {
    await run(new FaviconStore(dir, options), dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

const iconFiles = (dir: string): string[] =>
  readdirSync(dir)
    .filter((name) => name !== 'index.json')
    .sort()

test('the bytes decide the format, not the server', () => {
  assert.deepEqual(sniffIcon(PNG), { extension: '.png', mime: 'image/png' })
  assert.deepEqual(sniffIcon(ICO), { extension: '.ico', mime: 'image/x-icon' })
  const svg = Buffer.from('\uFEFF  <?xml version="1.0"?><svg xmlns="http://www.w3.org/2000/svg"></svg>')
  assert.deepEqual(sniffIcon(svg), { extension: '.svg', mime: 'image/svg+xml' })
  assert.equal(sniffIcon(Buffer.from('<html>not an icon</html>')), null)
  assert.equal(sniffIcon(Buffer.alloc(0)), null)
})

test('a declaration is chosen by what it is, and only http(s) pages have a site', () => {
  assert.equal(pickIcon(['chrome://favicon/x', pngData(PNG)]), pngData(PNG))
  assert.equal(pickIcon(['relative/icon.png', 'https://cdn.example/i.png']), 'https://cdn.example/i.png')
  assert.equal(pickIcon(['javascript:alert(1)']), null)
  assert.equal(originOf('https://a.example/path?q=1'), 'https://a.example')
  assert.equal(originOf('aster://history'), null)
  assert.equal(originOf('not a url'), null)
  const decoded = decodeDataIcon(pngData(PNG))
  assert.ok(decoded !== null)
  assert.deepEqual(Buffer.from(decoded), PNG)
})

test('a declared icon becomes one hashed file and a local address', async () => {
  await withStore({}, async (store, dir) => {
    assert.equal(await store.record('https://a.example/page', [pngData(PNG)]), true)
    const url = store.urlFor('https://a.example/other')
    assert.equal(url, iconUrl(iconKey(PNG), '.png'))
    const name = `${iconKey(PNG)}.png`
    assert.deepEqual(iconFiles(dir), [name])
    assert.equal(store.pathFor(name), join(dir, name))
    assert.equal(store.mimeFor(name), 'image/png')
    assert.equal(store.urlFor('https://b.example/'), null, 'an origin with no icon has no address')
  })
})

test('two origins declaring the same image share one file', async () => {
  await withStore({}, async (store, dir) => {
    assert.equal(await store.record('https://a.example/', [pngData(PNG)]), true)
    assert.equal(await store.record('https://b.example/', [pngData(PNG)]), true)
    assert.equal(iconFiles(dir).length, 1)
    assert.equal(store.urlFor('https://a.example/'), store.urlFor('https://b.example/'))
  })
})

test('an unchanged declaration costs no request', async () => {
  let fetches = 0
  const fetchIcon = async (): Promise<IconBytes> => {
    fetches += 1
    return { bytes: PNG }
  }
  await withStore({ fetchIcon }, async (store) => {
    assert.equal(await store.record('https://a.example/', ['https://a.example/favicon.png']), true)
    assert.equal(await store.record('https://a.example/', ['https://a.example/favicon.png']), false)
    assert.equal(fetches, 1)
    // A page that changes its declaration is fetched again.
    assert.equal(await store.record('https://a.example/', ['https://a.example/favicon-v2.png']), false)
    assert.equal(fetches, 2)
  })
})

test('the oldest origin goes when the origin limit is reached, and its file with it', async () => {
  let clock = 0
  await withStore({ now: () => ++clock, maxOrigins: 2 }, async (store, dir) => {
    await store.record('https://one.example/', [pngData(PNG)])
    await store.record('https://two.example/', [pngData(OTHER_PNG)])
    assert.equal(iconFiles(dir).length, 2)
    await store.record('https://three.example/', [pngData(Buffer.concat([PNG, Buffer.from([9])]))])
    assert.equal(store.urlFor('https://one.example/'), null, 'the least recently seen origin is gone')
    assert.notEqual(store.urlFor('https://two.example/'), null)
    assert.notEqual(store.urlFor('https://three.example/'), null)
    assert.equal(iconFiles(dir).length, 2)
  })
})

test('a file another origin still names survives eviction', async () => {
  let clock = 0
  await withStore({ now: () => ++clock, maxOrigins: 2 }, async (store, dir) => {
    await store.record('https://one.example/', [pngData(PNG)])
    await store.record('https://two.example/', [pngData(PNG)])
    await store.record('https://three.example/', [pngData(OTHER_PNG)])
    assert.equal(store.urlFor('https://one.example/'), null)
    assert.notEqual(store.urlFor('https://two.example/'), null)
    assert.equal(iconFiles(dir).length, 2, 'the shared image is still there for the origin that remains')
  })
})

test('an oversized download, a failed one and a non-image are refused without a file', async () => {
  const oversized = Buffer.concat([PNG, Buffer.alloc(600 * 1024)])
  const answers = new Map<string, IconBytes | null>([
    ['https://a.example/huge.png', { bytes: oversized }],
    ['https://a.example/missing.png', null],
    ['https://a.example/fake.png', { bytes: Buffer.from('GIF? no, html') }]
  ])
  await withStore({ fetchIcon: async (url) => answers.get(url) ?? null }, async (store, dir) => {
    assert.equal(await store.record('https://a.example/', ['https://a.example/huge.png']), false)
    assert.equal(await store.record('https://a.example/', ['https://a.example/missing.png']), false)
    assert.equal(await store.record('https://a.example/', ['https://a.example/fake.png']), false)
    assert.deepEqual(iconFiles(dir), [])
    assert.equal(store.urlFor('https://a.example/'), null)
  })
})

test('a file name that is not ours is refused, so a request cannot read anything else', async () => {
  await withStore({}, async (store, dir) => {
    writeFileSync(join(dir, 'notes.txt'), 'private')
    assert.equal(store.pathFor('../index.json'), null)
    assert.equal(store.pathFor('notes.txt'), null)
    assert.equal(store.pathFor('A'.repeat(64) + '.png'), null, 'uppercase hex is not a name this store writes')
    assert.equal(store.mimeFor('notes.txt'), null)
  })
})

test('a page with no site is not remembered', async () => {
  await withStore({}, async (store) => {
    assert.equal(await store.record('aster://history', [pngData(PNG)]), false)
    assert.equal(store.urlFor('aster://history'), null)
    assert.equal(await store.record('https://a.example/', []), false)
  })
})

test('the index survives a reload, and a corrupt one costs the cache rather than the app', async () => {
  const dir = mkdtempSync(join(os.tmpdir(), 'aster-favicons-'))
  try {
    const first = new FaviconStore(dir)
    await first.record('https://a.example/', [pngData(PNG)])
    const second = new FaviconStore(dir)
    assert.equal(second.urlFor('https://a.example/'), iconUrl(iconKey(PNG), '.png'))
    writeFileSync(join(dir, 'index.json'), '{ not json')
    const third = new FaviconStore(dir)
    assert.equal(third.urlFor('https://a.example/'), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the cache directory is created if it is not there yet', async () => {
  const root = mkdtempSync(join(os.tmpdir(), 'aster-favicons-'))
  const dir = join(root, 'deep', 'favicons')
  try {
    const store = new FaviconStore(dir)
    assert.equal(await store.record('https://a.example/', [pngData(PNG)]), true)
    assert.equal(existsSync(join(dir, `${iconKey(PNG)}.png`)), true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
