import assert from 'node:assert/strict'
import test from 'node:test'

import { parseM3u8, parseMpd } from '../src/main/media-manifest'

const MASTER = `#EXTM3U
#EXT-X-VERSION:3
#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aac",NAME="English",URI="audio/en.m3u8"
#EXT-X-STREAM-INF:BANDWIDTH=5000000,AVERAGE-BANDWIDTH=4500000,RESOLUTION=1920x1080,CODECS="avc1.640028,mp4a.40.2"
1080/index.m3u8
#EXT-X-STREAM-INF:BANDWIDTH=2500000,RESOLUTION=1280x720,CODECS="avc1.64001f,mp4a.40.2"
720/index.m3u8
#EXT-X-I-FRAME-STREAM-INF:BANDWIDTH=100000,URI="iframes.m3u8"
`

test('a master playlist yields renditions tallest first and its child playlists', () => {
  const info = parseM3u8(MASTER, 'https://media.example/master.m3u8')
  assert.equal(info.master, true)
  assert.deepEqual(
    info.variants.map((variant) => variant.height),
    [1080, 720]
  )
  assert.equal(info.variants[0]?.bandwidth, 4_500_000, 'AVERAGE-BANDWIDTH wins over the peak')
  assert.deepEqual(info.children, [
    'https://media.example/audio/en.m3u8',
    'https://media.example/1080/index.m3u8',
    'https://media.example/720/index.m3u8',
    'https://media.example/iframes.m3u8'
  ])
  assert.equal(info.audioOnly, false)
  assert.equal(info.drm, undefined)
})

test('a media playlist sums its segments and is VOD when it ends', () => {
  const media = `#EXTM3U
#EXT-X-PLAYLIST-TYPE:VOD
#EXTINF:4.0,
0.ts
#EXTINF:3.5,
1.ts
#EXT-X-ENDLIST
`
  const info = parseM3u8(media, 'https://media.example/1080/index.m3u8')
  assert.equal(info.master, false)
  assert.equal(info.duration, 7.5)
  assert.equal(info.live, false)
})

test('a media playlist without ENDLIST is live', () => {
  const info = parseM3u8('#EXTM3U\n#EXTINF:6,\n0.ts\n', 'https://media.example/live.m3u8')
  assert.equal(info.master, false)
  assert.equal(info.live, true)
})

test('a DRM key is named; plain AES-128 is not considered DRM', () => {
  const widevine = `#EXTM3U
#EXT-X-KEY:METHOD=SAMPLE-AES,URI="skd://key",KEYFORMAT="com.apple.streamingkeydelivery"
#EXTINF:4,
0.ts
`
  assert.equal(parseM3u8(widevine, 'https://media.example/x.m3u8').drm, 'FairPlay')
  const aes = '#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\n#EXTINF:4,\n0.ts\n'
  assert.equal(parseM3u8(aes, 'https://media.example/x.m3u8').drm, undefined)
})

test('an audio-only master says so', () => {
  const info = parseM3u8(
    '#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=128000,CODECS="mp4a.40.2"\naudio.m3u8\n',
    'https://media.example/a.m3u8'
  )
  assert.equal(info.audioOnly, true)
})

test('a DASH manifest yields video renditions, duration and live state', () => {
  const mpd = `<?xml version="1.0"?>
<MPD xmlns="urn:mpeg:dash:schema:mpd:2011" type="dynamic" mediaPresentationDuration="PT1H2M3.5S">
  <Period>
    <AdaptationSet mimeType="video/mp4">
      <Representation id="1" width="1280" height="720" bandwidth="2000000"/>
      <Representation id="2" width="1920" height="1080" bandwidth="4000000"/>
    </AdaptationSet>
    <AdaptationSet mimeType="audio/mp4">
      <Representation id="3" bandwidth="128000"/>
    </AdaptationSet>
  </Period>
</MPD>`
  const info = parseMpd(mpd)
  assert.deepEqual(
    info.variants.map((variant) => variant.height),
    [1080, 720]
  )
  assert.equal(info.duration, 3_723.5)
  assert.equal(info.live, true)
  assert.equal(info.drm, undefined)
})

test('ContentProtection marks a DASH stream as DRM and names the system when it can', () => {
  const mpd =
    '<MPD mediaPresentationDuration="PT10S"><Period><AdaptationSet><ContentProtection schemeIdUri="urn:uuid:edef8ba9-79d6-4ace-a3c8-27dcd51d21ed"/><Representation height="720" width="1280"/></AdaptationSet></Period></MPD>'
  const info = parseMpd(mpd)
  assert.equal(info.drm, 'Widevine')
  assert.equal(info.variants.length, 1)
})
