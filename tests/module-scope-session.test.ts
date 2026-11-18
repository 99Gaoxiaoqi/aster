/**
 * @kind regression
 *
 * Nothing at module scope may touch `session.*`.
 *
 * The packaged app showed "Session can only be received when app is ready" on every launch, from a single
 * line: `let webSession = electronSession.defaultSession`. `session.defaultSession` throws before the app is
 * ready, and a module's top-level statements run long before that.
 *
 * The suite could not catch it. Tests import these modules under node, where there is no Electron and no ready
 * phase, so the offending line is either stubbed or never reached. This is the one class of defect that a
 * green suite structurally cannot see, which is why it gets a source-shape assertion instead of a better test.
 *
 * Shape, not behaviour: the assertion reads the column of the access. A statement that begins at column 0 is
 * module scope; anything indented is inside a function, and those are the ones that run after ready. Crude,
 * and it is the crude thing that matches how the bug was written.
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

const REPO_ROOT = process.env.ASTER_REPO_ROOT ?? ''

const sourceFiles = (): string[] => {
  assert.ok(REPO_ROOT, 'ASTER_REPO_ROOT is not set - run the suite through `npm test`')
  const root = path.join(REPO_ROOT, 'src', 'main')
  return fs
    .readdirSync(root)
    .filter((name) => name.endsWith('.ts'))
    .map((name) => path.join(root, name))
}

test('no module-scope statement touches session.*', () => {
  const offenders: string[] = []
  for (const file of sourceFiles()) {
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/)
    lines.forEach((line, index) => {
      // Column 0 is module scope. A leading space means it is inside something that runs later.
      if (line !== line.trimStart()) return
      const access = line.search(/(electronSession|session)\.(defaultSession|fromPartition)/)
      if (access === -1) return
      if (line.trimStart().startsWith('//') || line.trimStart().startsWith('*')) return
      // A one-line arrow is a definition, not a call: the access happens when somebody invokes it, which is
      // after ready. This is the whole reason the resolver can live at module scope.
      const arrow = line.indexOf('=>')
      if (arrow !== -1 && arrow < access) return
      if (/^(export\s+)?(async\s+)?function\b/.test(line)) return
      offenders.push(`${path.basename(file)}:${index + 1}  ${line.trim()}`)
    })
  }
  assert.deepEqual(
    offenders,
    [],
    `these run before the app is ready, where session.* throws:\n  ${offenders.join('\n  ')}`
  )
})

test('the lazy resolver exists and falls back to the default session', () => {
  // The assertion above can be satisfied by deleting the line and breaking the app. This pins the replacement:
  // a resolver that returns the layout's session when there is one, and the default otherwise.
  const text = fs.readFileSync(path.join(REPO_ROOT, 'src', 'main', 'index.ts'), 'utf8')
  assert.match(text, /let webSession: Electron\.Session \| null = null/, 'webSession is initialised at module scope again')
  assert.match(text, /webSession \?\? electronSession\.defaultSession/, 'nothing falls back to the default session')
})
