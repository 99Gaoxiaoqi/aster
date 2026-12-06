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
 *
 * Since the two doors share `ImportPanel`, "reaches the import channels" now means "renders the panel that
 * reaches them": a copy of the form would have let one door narrow without the other, which is the failure
 * the shared component exists to prevent.
 */
test('bookmark import has a door outside the first-run wizard', () => {
  const settings = read('src/renderer/src/settings.tsx')
  assert.match(settings, /import \{ ImportSettings \} from '\.\/import-settings'/, 'settings no longer imports the import block')
  assert.match(settings, /<ImportSettings \/>/, 'settings imports the import block but never renders it')
})

test('the wizard is not the only thing that renders the import panel', () => {
  const wizard = read('src/renderer/src/first-run.tsx')
  const settings = read('src/renderer/src/import-settings.tsx')
  for (const [name, source] of [
    ['wizard', wizard],
    ['settings block', settings]
  ] as const) {
    assert.match(source, /<ImportPanel/, `${name} does not render the shared import panel`)
  }
  const panel = read('src/renderer/src/import-panel.tsx')
  assert.match(panel, /window\.aster\.import/, 'the panel never reaches the import channels')
  assert.match(panel, /api\.run\(/, 'the panel never asks main to run an import')
})

test('the surface reports what the import took, per category, not what the preview planned', () => {
  const source = read('src/renderer/src/import-panel.tsx')
  // `entry.imported` and `entry.skipped` come from the run result. A block that showed the preview as the
  // outcome would keep saying "412 imported" after a category failed.
  assert.match(source, /entry\.imported/, 'the result never shows the applied count')
  assert.match(source, /entry\.failed/, 'the result never shows failures')
  assert.match(source, /import\.resultCounts/, 'the result never renders the per-category counts')
})
