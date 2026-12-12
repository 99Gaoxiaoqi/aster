/**
 * @kind regression
 *
 * Every presence state the machine can produce must have words to show.
 *
 * `chrome.tsx` renders the tab strip's presence with a `switch` that returns `''` for anything it does not
 * recognise. That default is right as a runtime fallback and wrong as a place to hide a missing state: add a
 * seventh state to the table and the mark simply does not appear, with no error anywhere. A person reads
 * "nothing to say here" and cannot tell it from "the state was never named".
 *
 * The check is done on source text rather than by importing the renderer, because the renderer is a .tsx
 * module built by a different pipeline; the strings it must contain are literal `t('presence.<state>')`
 * calls, which the i18n gate already requires to be literal.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'

import { AGENT_STATES } from '../src/shared/agent-presence.js'

const root = process.env.ASTER_REPO_ROOT ?? process.cwd()

/** A state's words must exist once per language. Two catalogs ship today: zh-CN and en. */
const LANGUAGES = 2

function read(relative: string): string {
  return readFileSync(join(root, relative), 'utf8')
}

/**
 * What is missing, given the states the strip is supposed to cover.
 *
 * `idle` is the one state with no `case`: the strip draws nothing at all for it (`presence.state === 'idle'
 * ? null`). That is a decision, not an omission, so it is checked as a decision - the guard has to be in the
 * source - rather than quietly left out of the list, which would let the guard be deleted without a red.
 *
 * Both halves are checked because they fail differently: a missing `case` hides the mark, and a key in one
 * language only shows the mark as a blank slot to whoever reads that language.
 */
export function missingPresenceCoverage(
  states: readonly string[],
  chromeSource: string,
  catalogCount: (key: string) => number
): string[] {
  const problems: string[] = []
  for (const state of states) {
    if (state === 'idle') {
      if (!/state === 'idle'/.test(chromeSource)) {
        problems.push("idle: the strip is expected to draw nothing, and that guard is not in the source")
      }
    } else if (!new RegExp(`case '${state}':`).test(chromeSource)) {
      problems.push(`${state}: the tab strip has no case, so the mark renders as an empty slot`)
    }
    const key = `presence.${state}`
    const languages = catalogCount(key)
    if (languages !== LANGUAGES) {
      problems.push(`${state}: ${key} is in ${languages} of ${LANGUAGES} language catalogs`)
    }
  }
  return problems
}

const chrome = read('src/renderer/src/tab-row.tsx')
const catalogs = read('src/renderer/src/messages.ts')

/** How many language blocks define this key. */
const catalogCount = (key: string): number => {
  const literal = `'${key}'`
  let seen = 0
  for (let at = catalogs.indexOf(literal); at !== -1; at = catalogs.indexOf(literal, at + literal.length)) {
    seen += 1
  }
  return seen
}

test('every presence state has a case in the strip and a word in both languages', () => {
  assert.deepEqual(missingPresenceCoverage(AGENT_STATES, chrome, catalogCount), [])
})

// Positive control: the same function on a strip that lost one case reports exactly that state.
test('the check reports a state the strip does not handle', () => {
  const withoutDone = chrome.replace(/case 'done':/, "case 'done-unused':")
  const problems = missingPresenceCoverage(AGENT_STATES, withoutDone, catalogCount)
  assert.equal(problems.length, 1)
  assert.match(problems[0] ?? '', /^done: the tab strip has no case/)
})

// The idle exemption is checked as a decision: delete the guard that draws nothing and this goes red. It is
// asked about idle alone so the answer does not depend on any other state's case being present.
test('the check holds the idle exemption to the guard that states it', () => {
  const noGuard = chrome.replace(/state === 'idle'/, "state === 'idle-unused'")
  const problems = missingPresenceCoverage(['idle'], noGuard, catalogCount)
  assert.equal(problems.length, 1)
  assert.match(problems[0] ?? '', /^idle: the strip is expected to draw nothing/)
})

// Positive control, second half: a key translated once is not covered, even though the strip handles it.
test('the check reports a key that only one language carries', () => {
  const halfTranslated = (key: string): number => Math.min(catalogCount(key), 1)
  const problems = missingPresenceCoverage(['idle'], chrome, halfTranslated)
  assert.equal(problems.length, 1)
  assert.match(problems[0] ?? '', /^idle: presence\.idle is in 1 of 2 language catalogs/)
})

// A guard on the guard: if the catalog scan stopped finding keys at all, every state would report as
// missing and the first test would fail for the wrong reason. This states the real numbers.
test('the scan itself finds the keys it is looking for', () => {
  assert.equal(catalogCount('presence.idle'), LANGUAGES)
  assert.equal(catalogCount('presence.not-a-real-state'), 0)
})
