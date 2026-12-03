/**
 * @kind detection
 *
 * Remote access's wiring: the settings surface mounts it, every channel the preload invokes has a
 * handler in main, quitting closes it, and removing a Profile tells it. The rules themselves live
 * in remote-core.test.ts and remote-server.test.ts; this file catches the class of failure where
 * both sides exist and nothing connects them.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'

const source = (path: string): string => readFileSync(path, 'utf8')

const CHANNELS = [
  'aster:remote:state',
  'aster:remote:token',
  'aster:remote:turnOn',
  'aster:remote:turnOff',
  'aster:remote:setProfile',
  'aster:remote:rotateKey',
  'aster:remote:disconnectAll',
  'aster:remote:setTunnel',
  'aster:remote:setAutoOff',
  'aster:remote:retry'
]

test('Settings mounts the remote access surface', () => {
  assert.match(source('src/renderer/src/settings.tsx'), /<RemoteSettings \/>/)
})

test('every remote channel is both invoked by the preload and handled by main', () => {
  const preload = source('src/preload/index.ts')
  const main = source('src/main/index.ts')
  for (const channel of CHANNELS) {
    assert.ok(preload.includes(`invoke('${channel}'`), `${channel}: the preload never invokes it`)
    assert.ok(main.includes(`handle('${channel}'`), `${channel}: nothing serves it`)
  }
  // The renderer bridge is a hand-written copy; a member missing there is a type error, not a runtime
  // one, but the copy is what the component imports, so it is asserted too.
  assert.match(source('src/renderer/src/bridge.ts'), /remote: \{/)
})

test('quitting closes the tunnel and the server', () => {
  assert.match(source('src/main/index.ts'), /app\.on\('will-quit'[\s\S]*?remote\?\.close\(\)/)
})

test('removing a Profile tells remote access, so its own removal turns it off', () => {
  assert.match(source('src/main/index.ts'), /aster:profiles:remove'[\s\S]*?remote\?\.profilesChanged\(\)/)
})

test('the remote tool allowlist is exactly the six web-page tools', () => {
  const shared = source('src/shared/remote.ts')
  const names = [...shared.matchAll(/name: '([a-z_]+)'/g)].map((match) => match[1])
  assert.deepEqual(names, ['list_tabs', 'read_tab', 'screenshot_tab', 'open_tab', 'navigate_tab', 'close_tab'])
})
