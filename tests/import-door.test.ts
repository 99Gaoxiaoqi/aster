import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

// The suite runs from a temporary copy of tests/, so the repository root comes from the runner the same way
// every other source-reading test gets it.
const root = process.env.ASTER_REPO_ROOT ?? join(__dirname, '..')
const read = (relative: string) => readFileSync(join(root, relative), 'utf8')

/**
 * A feature whose only door is a screen shown once is unreachable for everyone who skips that screen.
 *
 * This is the same question `unwired-modules` asks one level up: that test asks whether any code imports a
 * module (the code can run); this one asks whether any surface other than a dismissible one offers the feature
 * (a person can reach it). The wizard is dismissible and marks first-run as answered, so the settings page has
 * to be a second door - and if someone removes it, this says so instead of leaving a feature nobody can open.
 */
test('bookmark import has a door outside the first-run wizard', () => {
  const settings = read('src/renderer/src/settings.tsx')
  assert.match(settings, /import \{ ImportSettings \} from '\.\/import-settings'/, 'settings no longer imports the import block')
  assert.match(settings, /<ImportSettings \/>/, 'settings imports the import block but never renders it')
})

test('the wizard is not the only thing that renders the import channels', () => {
  const wizard = read('src/renderer/src/first-run.tsx')
  const settings = read('src/renderer/src/import-settings.tsx')
  for (const [name, source] of [
    ['wizard', wizard],
    ['settings block', settings]
  ] as const) {
    assert.match(source, /aster:import|importApi/, `${name} does not reach the import channels`)
  }
})

test('the settings block reports what the library took, not what the scan planned', () => {
  const source = read('src/renderer/src/import-settings.tsx')
  // `added` comes from the apply result. A block that showed `planned` as the outcome would keep saying
  // "imported 412" after the store refused 3 of them.
  assert.match(source, /outcome\.added/, 'the block never shows the applied count')
  assert.doesNotMatch(source, /新增 \{planned\}/, 'the block shows the planned count as the outcome')
})
