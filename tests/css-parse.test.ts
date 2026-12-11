/**
 * @kind detection
 *
 * The renderer stylesheet must parse, and this gate must be able to see it not parsing.
 *
 * The bug that earned this file: a stray `"` at the start of `.engine-settings-meta`'s selector. The
 * production build succeeded and the token gate reported "0 violations across 3368 declarations",
 * because neither one parses selectors - the browser dropped the rule and only that row lost its
 * styling. A green build is a claim about bundling, not about CSS grammar.
 *
 * The second test feeds the parser the same bytes with that quote put back and requires a rejection:
 * "no errors" only means something if the gate can produce one.
 *
 * lightningcss is declared in devDependencies even though Vite already installs it: the parser is this
 * gate's measuring instrument, not an artifact of the build. Reaching through a bundler's transitive
 * dependency means the gate breaks the day that bundler reshapes its tree - exactly when it is needed.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { transform } from 'lightningcss'

const root = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const stylesheet = join(root, 'src/renderer/src/styles.css')

const parse = (code: string) => transform({ filename: stylesheet, code: Buffer.from(code), errorRecovery: false })

test('the renderer stylesheet parses with zero errors and zero warnings', () => {
  const result = parse(readFileSync(stylesheet, 'utf8'))
  assert.deepEqual(
    result.warnings.map((warning) => warning.message),
    []
  )
})

test('the gate itself rejects a selector that starts with a quote', () => {
  const css = readFileSync(stylesheet, 'utf8')
  const broken = css.replace('\n.engine-settings-meta', '\n".engine-settings-meta')
  assert.notEqual(broken, css, 'the fixture line moved; update this gate with it')
  assert.throws(() => parse(broken), /Invalid empty selector/)
})
