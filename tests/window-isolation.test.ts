/**
 * @kind detection
 *
 * The window-level privacy and routing promises, read from the wiring that cannot be exercised
 * without Electron. The pure pieces have their own tests; this one fails when a later edit removes
 * the connection between them - the shape that made the private-tab promise hold before this file.
 */
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

const ROOT = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const read = (rel: string): string => readFileSync(join(ROOT, rel), 'utf8')
/** The composition root plus the window factory it now calls; the window wiring may live in either. */
const windowSources = (): string => [read('src/main/index.ts'), read('src/main/window/create.ts')].join('\n')

test('a private window is built with its own in-memory partition, not the shared one', () => {
  const main = windowSources()
  assert.match(
    main,
    /kind === 'private' \? (?:deps\.)?inMemorySessionFor\((?:deps\.)?privatePartitionFor\((?:deps\.)?(?:randomUUID|newId)\(\)\)\)/,
    'a private window has no session of its own; it would share the regular one'
  )
  assert.match(main, /\.\.\.\(privateSession === null \? \{\} : \{ session: privateSession \}\)/, 'the window shell itself still browses in the default session')
  assert.match(main, /manager\.defaultPrivate = true/, 'tabs in a private window could be created as regular tabs')
  assert.match(main, /manager\.setPrivateSession\(\(\) => session\)/, 'the manager was not told which in-memory session to use')
})

test('private and Little windows write no session, no history and no activity', () => {
  const main = windowSources()
  assert.match(main, /manager\.persistSession = context\.kind === 'regular'/, 'every window writes the session file')
  assert.match(main, /manager\.extensionVisible = context\.kind === 'regular'/, 'a private or Little window can reach the extension library')
  assert.match(main, /kind === 'regular'\s*\?\s*\(entry\) => (?:deps\.)?activity\(\)\?\.append\(entry\)\s*:\s*undefined/, 'a private page can be written to the activity log')
  assert.match(main, /kind === 'regular'\s*\?\s*\(visit\) =>/, 'a private page can be written to history')
})

test('the session file is written from regular windows only and keeps every window', () => {
  const main = read('src/main/index.ts')
  const writer = /function writeSessionsNow\(\): void \{[\s\S]*?\n\}/.exec(main)
  assert.ok(writer !== null, 'writeSessionsNow is gone')
  assert.match(writer[0], /windows\.regular\(\)/, 'the session writer enumerates every window kind')
  assert.match(writer[0], /serializeSessionWindows|writeSession\(/, 'the session writer no longer writes the window list')
  const restore = /function openInitial\([\s\S]*?\n\}/.exec(main)
  assert.ok(restore !== null, 'openInitial is gone')
  assert.match(restore[0], /context\.kind === 'regular'/, 'a non-regular window can be restored from a snapshot')
})

test('link dispositions go through the shared routing rule', () => {
  const main = read('src/main/index.ts')
  assert.match(main, /routeWindowOpen\(context\.kind, disposition, newWindowTarget\(\)\)/, 'the window sensor bypasses the routing rule')
  assert.match(
    read('src/main/browser-manager.ts'),
    /this\.windowOpenSink\?\.\(details\.url, details\.disposition, details\.features\)/,
    'the page handler discards the disposition, so a foreground link becomes a background tab again'
  )
})

test('a second launch routes its arguments instead of only focusing a window', () => {
  const main = read('src/main/index.ts')
  const handler = /app\.on\('second-instance'[\s\S]*?\n\}\)/.exec(main)
  assert.ok(handler !== null, 'the second-instance handler is gone')
  assert.match(handler[0], /launchTargets\(/, 'the launched address is parsed nowhere')
  assert.match(handler[0], /for \(const url of targets\) openFromSystem\(url\)/, 'the parsed link is not opened')
  assert.match(main, /appArguments\(process\.argv, process\.defaultApp === true\)/, 'the first launch parses its own argv')
})

test('a Little Window is centred, transient, and can move into a regular window', () => {
  // The handlers may live in the composition root or in a family file under `src/main/ipc/` (#92).
  const handlers = [read('src/main/index.ts'), read('src/main/window/create.ts')]
  for (const name of readdirSync(join(ROOT, 'src/main/ipc'))) {
    if (name.endsWith('.ts')) handlers.push(read(`src/main/ipc/${name}`))
  }
  const main = handlers.join(String.fromCharCode(10))
  assert.match(main, /littleWindowBounds\(/, 'the Little Window has no position rule')
  assert.match(main, /function moveLittleToRegular\(context: WindowContext\): boolean/, 'the Little Window cannot be taken into Aster')
  assert.match(main, /regular\.browser\.createTab\(\{ url: tab\.url, active: true \}\)/, 'moving the page does not create the tab')
  assert.match(main, /handleIpc\('aster:little:moveToAster'/, 'nothing serves the Little Window action')
})
