import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const ROOT = resolve(process.env.ASTER_REPO_ROOT ?? process.cwd())
const SOURCE = readFileSync(resolve(ROOT, 'src/main/sources.ts'), 'utf8').replace(/\r\n/g, '\n')

// `sources.ts` holds three values that belong to one window. The first version held them in module-level
// `let`s, which made them process-wide: with two windows open, whichever configured itself last owned the
// shortcut binder and the private session for both. The field it replaced carried a comment saying exactly
// that, and the change that moved it deleted the comment and then did the thing it warned about.
//
// No test in this repository constructs two managers - `rg "new BrowserManager" src/ tests/` finds nothing,
// because the suite runs without a window - so the isolation itself cannot be asserted here. What can be
// asserted is that the shape which made the bug possible is gone: no mutable module scope. That is weaker
// than the property, and the backlog says so; it is still the difference between a comment nobody can fail
// and a check that fails.
const moduleScopeDeclarations = (text: string): string[] => {
  const found: string[] = []
  let depth = 0
  for (const line of text.split('\n')) {
    const trimmed = line.trim()
    // Only top-level statements: a `let` inside `createSources` is the whole point of the factory.
    if (depth === 0 && /^(export\s+)?(let|var)\s/.test(trimmed)) found.push(trimmed)
    for (const char of line) {
      if (char === '{') depth++
      else if (char === '}') depth--
    }
  }
  return found
}

test('sources.ts declares no mutable state at module scope', () => {
  const found = moduleScopeDeclarations(SOURCE)
  assert.deepEqual(found, [], `module scope declares mutable state: ${found.join(' | ')}`)
})

// The check above is only worth anything if it can fail. This is the positive control: the same function,
// given the shape that shipped once, must name it. Without this the assertion could be reading an empty
// string and passing for the wrong reason.
test('the module-scope check names a mutable declaration when there is one', () => {
  const regressed = `let webSessionSource: (() => Electron.Session) | null = null\nexport const createSources = () => {\n  let inside = 1\n  return inside\n}\n`
  const found = moduleScopeDeclarations(regressed)
  assert.equal(found.length, 1, 'the check missed a module-level let')
  assert.match(found[0], /^let webSessionSource/, 'the check named the wrong line')
})

// And the state really is per instance: two factories do not see each other. This is testable without a
// window, because the factory itself needs nothing but the closures it creates.
test('two instances do not share state', async () => {
  const { createSources } = (await import('../src/main/sources.js')) as typeof import('../src/main/sources')
  const a = createSources()
  const b = createSources()
  const binder = { attach: () => undefined }
  a.useShortcutBinder(binder)
  assert.equal(a.shortcutBinderFrom(), binder)
  assert.equal(b.shortcutBinderFrom(), null, 'one instance saw the other instance binder')
  const session = (() => undefined) as unknown as () => Electron.Session
  b.usePrivateSession(session)
  assert.equal(a.privateSessionFrom(), null, 'one instance saw the other instance private session')
})
