/**
 * @kind detection
 *
 * An `aster://` page loads in whatever session its tab browses in.
 *
 * The break this closes (real window, packaged build): the history page was a white tab with no DOM and
 * `crashed: true` on the tab. The handler was registered with `protocol.handle('aster', ...)` on the
 * **default** session only, while a tab in a non-default profile browses in
 * `persist:aster-profile-<id>` - where no handler existed, so the load failed with
 * ERR_UNKNOWN_URL_SCHEME and the view stayed empty. The same hole covers the split layout's page
 * partition and a private window's in-memory session.
 *
 * The assertions name the four session sources that must install the handlers, because each call site is
 * the fix: removing one re-opens the blank page for that kind of tab. They are source checks by
 * necessity - a session object cannot be created outside Electron, and the failure mode is wiring, which
 * is exactly what a source check sees.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''
const read = (rel: string): string => readFileSync(path.join(REPO_ROOT, rel), 'utf8')
const code = (text: string): string => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/[^\n]*/g, '$1')

test('one installer registers both schemes, once per session', () => {
  const main = code(read('src/main/index.ts'))
  const installer = /function installInternalProtocols\(target: Electron\.Session\)[\s\S]*?\n\}/.exec(main)
  assert.ok(installer !== null, 'installInternalProtocols is missing from src/main/index.ts')
  assert.match(installer[0], /protocolSessions\.has\(target\)/, 'registering a second time throws, so it must be guarded')
  assert.match(installer[0], /target\.protocol\.handle\('aster', page\)/)
  assert.match(installer[0], /target\.protocol\.handle\(ICON_SCHEME, icon\)/, 'a profile page needs its favicons too')
})

test('the default session is served at bootstrap', () => {
  const main = code(read('src/main/index.ts'))
  assert.match(main, /installInternalProtocols\(electronSession\.defaultSession\)/)
  assert.doesNotMatch(
    main,
    /(?<!target\.)protocol\.handle\('aster'/,
    'registering on the module-level protocol is the default session only - the bug being pinned'
  )
})

test('every other session a tab can browse in is served', () => {
  const main = code([read('src/main/index.ts'), read('src/main/window/create.ts')].join('\n'))
  assert.match(
    main,
    /const madeSession = electronSession\.fromPartition\(partitionOf\(profileId\)\)[\s\S]{0,200}?installInternalProtocols\(madeSession\)/,
    'a profile partition gets the handlers as it is made'
  )
  assert.match(
    main,
    /pageSessions\.forEach\(\(target, index\) => \{[\s\S]{0,200}?installInternalProtocols\(target\)/,
    'the page session (split layout) and the shared private session get the handlers'
  )
  assert.match(
    main,
    /kind === 'private' \? deps\.inMemorySessionFor\(deps\.privatePartitionFor\(deps\.newId\(\)\)\) : null[\s\S]{0,120}?deps\.installInternalProtocols\(privateSession\)/,
    "a private window's own in-memory session gets the handlers"
  )
})
