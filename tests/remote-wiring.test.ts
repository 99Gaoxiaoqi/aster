/**
 * @kind detection
 *
 * Remote access's wiring: the settings surface mounts it, every channel the preload invokes has a
 * handler in main, quitting closes it, and removing a Profile tells it. The rules themselves live
 * in remote-core.test.ts and remote-server.test.ts; this file catches the class of failure where
 * both sides exist and nothing connects them.
 */
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import test from 'node:test'

import { codeOnly } from './support/source-window.js'

/**
 * Read as code. Every assertion here is "this channel is registered" or "this call is at this site" - and a
 * registration line that has been commented out still reads as text. The stripper is the shared one.
 */
const source = (path: string): string => codeOnly(readFileSync(path, 'utf8'))

const CHANNELS = [
  'aster:remote:state',
  'aster:remote:token',
  'aster:remote:keyToken',
  'aster:remote:addKey',
  'aster:remote:revokeKey',
  'aster:remote:renameKey',
  'aster:remote:dismissNewIp',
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
  // The family may live in the composition root or in a file under `src/main/ipc/`. Reading only
  // `index.ts` would keep this green after an extraction - by finding nothing to check.
  const handlers = [source('src/main/index.ts')]
  for (const name of readdirSync('src/main/ipc')) {
    if (name.endsWith('.ts')) handlers.push(source(`src/main/ipc/${name}`))
  }
  const main = handlers.join('\n')
  for (const channel of CHANNELS) {
    assert.ok(preload.includes(`invoke('${channel}'`), `${channel}: the preload never invokes it`)
    assert.ok(main.includes(`handleIpc('${channel}'`), `${channel}: nothing serves it`)
  }
  // A channel name that exists in a family file nobody calls serves nothing. The scan above only
  // proves the name is written somewhere; this proves the file it lives in is registered. Since
  // #114 the call may sit in an assembly, so "registered" means: the root calls that assembly.
  const root = source('src/main/index.ts')
  const wired = [root]
  for (const match of root.matchAll(/assemble([A-Za-z]+)\(/g)) {
    const file = `src/main/ipc/assembly/${match[1].replace(/[A-Z]/g, (c, i) => (i === 0 ? c.toLowerCase() : `-${c.toLowerCase()}`))}.ts`
    if (existsSync(file)) wired.push(source(file))
  }
  assert.match(
    wired.join('\n'),
    /registerRemoteIpc\(\{/,
    'the remote family is not called from the root or from an assembly the root calls - a file nobody imports serves no channel'
  )
  // The renderer bridge is a hand-written copy; a member missing there is a type error, not a runtime
  // one, but the copy is what the component imports, so it is asserted too.
  assert.match(source('src/renderer/src/bridge.ts'), /remote: \{/)
})

test('quitting closes the tunnel and the server', () => {
  assert.match(source('src/main/index.ts'), /app\.on\('will-quit'[\s\S]*?remote\?\.close\(\)/)
})

test('removing a Profile tells remote access, so its own removal turns it off', () => {
  // The handler may live in the root or in a family file (#92): read both, the way the channel scan does.
  const handlers = [source('src/main/index.ts')]
  for (const name of readdirSync('src/main/ipc')) {
    if (name.endsWith('.ts')) handlers.push(source(`src/main/ipc/${name}`))
  }
  assert.match(handlers.join('\n'), /aster:profiles:remove'[\s\S]*?profilesChanged\(\)/)
})

test('the remote tool allowlist is exactly the six web-page tools', () => {
  const shared = source('src/shared/remote.ts')
  const names = [...shared.matchAll(/name: '([a-z_]+)'/g)].map((match) => match[1])
  assert.deepEqual(names, ['list_tabs', 'read_tab', 'screenshot_tab', 'open_tab', 'navigate_tab', 'close_tab'])
})
