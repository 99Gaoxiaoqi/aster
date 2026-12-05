import assert from 'node:assert/strict'
import test from 'node:test'

import { classifyMedia, MediaSniffer, type ResponseStartedDetails, type SnifferContents } from '../src/main/media-sniffer'

test('a video response is a file with its extension from the URL', () => {
  assert.deepEqual(classifyMedia('https://cdn.example/movies/clip.mp4', 'video/mp4', 5_000_000), {
    kind: 'file',
    ext: 'mp4',
    mime: 'video/mp4',
    size: 5_000_000
  })
})

test('a video MIME without an extension gets one from the MIME type', () => {
  assert.equal(classifyMedia('https://cdn.example/stream/abc', 'video/webm', 900_000)?.ext, 'webm')
})

test('HLS and DASH are recognised by MIME or extension', () => {
  assert.equal(classifyMedia('https://cdn.example/x', 'application/vnd.apple.mpegurl', undefined)?.kind, 'hls')
  assert.equal(classifyMedia('https://cdn.example/live.m3u8', '', undefined)?.kind, 'hls')
  assert.equal(classifyMedia('https://cdn.example/x.mpd', '', undefined)?.kind, 'dash')
})

test('segments, byte-range chunks and tiny files are not media entries', () => {
  assert.equal(classifyMedia('https://cdn.example/seg/1.ts', 'video/mp2t', 400_000), null)
  assert.equal(classifyMedia('https://cdn.example/seg/1.m4s', 'video/iso.segment', 400_000), null)
  assert.equal(classifyMedia('https://cdn.example/v.mp4?range=0-1000', 'video/mp4', 5_000_000), null)
  assert.equal(classifyMedia('https://cdn.example/sound.mp3', 'audio/mpeg', 12_000), null)
  assert.equal(classifyMedia('https://cdn.example/player.js', 'text/javascript', 40_000), null)
})

test('an error page answering a media-looking URL is not a file', () => {
  assert.equal(classifyMedia('https://cdn.example/missing.mp4', 'text/html', 800), null)
  assert.equal(classifyMedia('https://cdn.example/missing.mp4', 'application/json', 800), null)
})

test('YouTube googlevideo chunks are left to yt-dlp', () => {
  assert.equal(classifyMedia('https://rr1.googlevideo.com/videoplayback.mp4', 'video/mp4', 5_000_000), null)
})

/** A fake page whose <video> can be "loaded" by a response event. */
const harness = (manifest?: { url: string; text: string }) => {
  const listeners: Array<(details: ResponseStartedDetails) => void> = []
  const session = {
    webRequest: {
      onResponseStarted(listener: (details: ResponseStartedDetails) => void) {
        listeners.push(listener)
      }
    }
  }
  const contents: SnifferContents = {
    getURL: () => 'https://page.example/watch',
    getTitle: () => 'A movie page',
    on: () => undefined,
    once: () => undefined
  }
  const sniffer = new MediaSniffer(
    { tab: (id) => (id === 7 ? { tabId: 42, webContents: contents } : undefined) },
    async (url) => (manifest !== undefined && url === manifest.url ? manifest.text : null)
  )
  sniffer.install(session)
  sniffer.watch(42, contents)
  const respond = (details: Partial<ResponseStartedDetails>): void => {
    for (const listener of listeners) {
      listener({
        id: 1,
        url: 'https://cdn.example/clip.mp4',
        method: 'GET',
        webContentsId: 7,
        statusCode: 200,
        referrer: 'https://page.example/watch',
        responseHeaders: {},
        ...details
      })
    }
  }
  return { sniffer, respond }
}

test('sniffer keeps a tab list, deduplicates by URL and asks for the whole length of a 206', () => {
  const { sniffer, respond } = harness()
  respond({
    url: 'https://cdn.example/clip.mp4',
    responseHeaders: { 'content-type': ['video/mp4'], 'content-range': ['bytes 0-1/5242880'] },
    statusCode: 206
  })
  respond({ url: 'https://cdn.example/clip.mp4', responseHeaders: { 'content-type': ['video/mp4'] } })
  const items = sniffer.list(42)
  assert.equal(items.length, 1)
  assert.equal(items[0]?.size, 5_242_880)
  assert.equal(items[0]?.title, 'clip')
  assert.equal(items[0]?.referer, 'https://page.example/watch')
  assert.equal(sniffer.list(99).length, 0, 'another tab must not see it')
})

test('an HLS master is inspected through the page session and its renditions are offered', async () => {
  const master = `#EXTM3U
#EXT-X-STREAM-INF:BANDWIDTH=800000,RESOLUTION=640x360,CODECS="avc1,mp4a"
360/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=3000000,RESOLUTION=1920x1080,CODECS="avc1,mp4a"
1080/index.m3u8
`
  const media = '#EXTM3U\n#EXTINF:10,\n0.ts\n#EXT-X-ENDLIST\n'
  const listeners: Array<(details: ResponseStartedDetails) => void> = []
  const contents: SnifferContents = {
    getURL: () => 'https://page.example/watch',
    getTitle: () => 'A movie page',
    on: () => undefined,
    once: () => undefined
  }
  const sniffer = new MediaSniffer(
    { tab: () => ({ tabId: 42, webContents: contents }) },
    async (url) =>
      url === 'https://cdn.example/master.m3u8'
        ? master
        : url.endsWith('/index.m3u8')
          ? media
          : null
  )
  sniffer.install({ webRequest: { onResponseStarted: (listener) => listeners.push(listener) } })
  const inspected = Promise.withResolvers<void>()
  sniffer.onChange((tabId) => {
    if (tabId === 42 && sniffer.list(42)[0]?.variants !== undefined) inspected.resolve()
  })
  listeners[0]?.({
    id: 1,
    url: 'https://cdn.example/master.m3u8',
    method: 'GET',
    webContentsId: 7,
    statusCode: 200,
    referrer: 'https://page.example/watch',
    responseHeaders: { 'content-type': ['application/vnd.apple.mpegurl'] }
  })
  await inspected.promise
  const item = sniffer.list(42)[0]
  assert.equal(item?.kind, 'hls')
  assert.deepEqual(
    item?.variants?.map((variant) => variant.height),
    [1080, 360]
  )
  assert.equal(item?.duration, 10)
})
