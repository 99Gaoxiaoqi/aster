import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const ROOT = process.env.ASTER_REPO_ROOT ?? ''
const MAIN = path.join(ROOT, 'src', 'main')

const walk = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) return walk(file)
    return entry.isFile() && entry.name.endsWith('.ts') ? [file] : []
  })

const relative = (file: string): string => path.relative(ROOT, file).replaceAll(path.sep, '/')

test('the main process does not gain a new synchronous subprocess', () => {
  const found = walk(MAIN)
    .filter((file) => /\b(execFileSync|execSync|spawnSync)\b/.test(readFileSync(file, 'utf8')))
    .map(relative)
    .sort()

  assert.deepEqual(
    found,
    ['src/main/import/process-running.ts'],
    'main is the IPC loop; a synchronous child process blocks every other request. The import worker may use one, and it must say why in its comment.'
  )

  const allowed = readFileSync(path.join(MAIN, 'import', 'process-running.ts'), 'utf8')
  assert.match(allowed, /runs inside `import-worker`, not the main process/, 'the one allowed sync call must carry its reason')
})

test('default-browser status does not spawn reg', () => {
  // The family may live in the composition root or in a file under `src/main/ipc/` (#92). Reading only
  // `index.ts` would make this pass by finding nothing once the handler moves.
  const ipcDir = path.join(MAIN, 'ipc')
  const source = [
    readFileSync(path.join(MAIN, 'index.ts'), 'utf8'),
    ...readdirSync(ipcDir)
      .filter((name) => name.endsWith('.ts'))
      .map((name) => readFileSync(path.join(ipcDir, name), 'utf8'))
  ].join(String.fromCharCode(10))
  const start = source.indexOf("ipcMain.handle('aster:defaultBrowser:status'")
  assert.ok(start > 0, 'the default-browser status handler moved')
  const end = source.indexOf('\n  })', start)
  const handler = source.slice(start, end)
  assert.match(handler, /app\.isDefaultProtocolClient\('https'\)/, 'use Electron’s direct OS query')
  assert.doesNotMatch(handler, /\b(execFileSync|execSync|spawnSync|execFile)\b/, 'no child process belongs in the status handler')
})
