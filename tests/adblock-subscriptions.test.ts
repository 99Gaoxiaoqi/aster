/**
 * @kind regression
 *
 * Subscriptions and the host index. The behaviours worth pinning are the ones a plausible shortcut gets
 * wrong: an allow rule in a subscription must still beat a block rule from another list, the index must
 * answer exactly like the linear matcher, a failed fetch must keep the previous copy, and a restart must
 * not refetch a cache that is still fresh.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  compileRules,
  indexRules,
  shouldBlock,
  shouldBlockIndexed,
  type CompiledRule,
  type RuleRequest
} from '../src/main/adblock'
import { AdblockSubscriptions, ADBLOCK_LISTS, DEFAULT_LISTS } from '../src/main/adblock-subscriptions'

const RULES = [
  '||ads.example^',
  '||tracker.example^$third-party',
  '@@||ads.example/allowed^',
  '/banner/*',
  '||cdn.example^$image',
  '||global.example^'
]

const compiled = (): CompiledRule[] => compileRules(RULES.join('\n')).rules

const request = (url: string, over: Partial<RuleRequest> = {}): RuleRequest => ({
  url,
  resourceType: 'script',
  firstParty: false,
  ...over
})

test('the indexed matcher answers exactly like the linear one', () => {
  const rules = compiled()
  const index = indexRules(rules)
  const urls = [
    'https://ads.example/banner.js',
    'https://ads.example/allowed/image.png',
    'https://sub.ads.example/x',
    'https://tracker.example/pixel',
    'https://cdn.example/logo.png',
    'https://cdn.example/script.js',
    'https://global.example/x',
    'https://unrelated.test/banner',
    'http://example.com/ads.example'
  ]
  for (const url of urls) {
    for (const resourceType of ['script', 'image', 'document'] as const) {
      for (const firstParty of [true, false]) {
        const linear = shouldBlock(rules, request(url, { resourceType, firstParty }))
        const indexed = shouldBlockIndexed(index, request(url, { resourceType, firstParty }))
        assert.deepEqual(indexed, linear, `${url} as ${resourceType}, firstParty=${firstParty}`)
      }
    }
  }
})

test('an index keyed by host finds rules on deeper subdomains', () => {
  const index = indexRules(compiled())
  const decision = shouldBlockIndexed(index, request('https://deep.sub.ads.example/x'))
  assert.equal(decision.blocked, true)
  assert.equal(decision.by, '||ads.example^')
})

test('a subscription list stores its compiled rules and reports what it refused', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-adblock-'))
  try {
    const fetched: string[] = []
    const subscriptions = new AdblockSubscriptions(dir, {
      fetchText: async (url) => {
        fetched.push(url)
        return '||ads.example^\n##.ad-banner\n||tracker.example^$third-party'
      },
      compile: async (text) => {
        const result = compileRules(text)
        return { rules: result.rules, invalid: result.invalid.length }
      },
      now: () => 1_000
    })
    assert.deepEqual(subscriptions.enabled(), DEFAULT_LISTS)
    assert.equal(subscriptions.rules().length, 0, 'nothing compiled before the first fetch')

    const failed = await subscriptions.refresh()
    assert.deepEqual(failed, [])
    assert.equal(fetched.length, 2, 'one fetch per enabled list')
    const first = subscriptions.report()
    assert.equal(first.lists.find((list) => list.id === 'easylist')?.rules, 2)
    assert.equal(first.lists.find((list) => list.id === 'easylist')?.invalid, 1)
    assert.equal(first.updated, 1_000)
    assert.equal(subscriptions.rules().length, 4, 'two lists, two rules each')

    // Cached JSON is what the rules came from, and it is on disk.
    const file = join(dir, 'easylist.json')
    assert.ok(JSON.parse(readFileSync(file, 'utf8')).rules.length > 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a fresh cache is not fetched again, and a restart reads it from disk', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-adblock-'))
  try {
    const fetchText = async (): Promise<string> => '||ads.example^'
    const compile = async (text: string) => ({ rules: compileRules(text).rules, invalid: 0 })
    const first = new AdblockSubscriptions(dir, { fetchText, compile, now: () => 1_000 })
    await first.refresh()
    assert.equal(first.rules().length, 2)

    const second = new AdblockSubscriptions(dir, { fetchText, compile, now: () => 2_000 })
    assert.equal(second.report().updated, 1_000, 'read back from disk')
    // The second instance never fetched yet still has rules: a restart is not an empty blocker.
    assert.equal(second.rules().length, 2)
    const failed = await second.refresh()
    assert.deepEqual(failed, [])
    assert.equal(second.report().updated, 1_000, 'still inside the day: no refetch')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a failed refresh keeps the previous copy and names the list', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-adblock-'))
  try {
    let fail = false
    const subscriptions = new AdblockSubscriptions(dir, {
      fetchText: async () => {
        if (fail) throw new Error('offline')
        return '||ads.example^'
      },
      compile: async (text) => ({ rules: compileRules(text).rules, invalid: 0 }),
      now: () => 1_000
    })
    await subscriptions.refresh()
    fail = true
    const failed = await subscriptions.refresh(0)
    assert.deepEqual(failed, ['easylist', 'easyprivacy'])
    assert.equal(subscriptions.rules().length, 2, 'the old copy still serves: two lists, one rule each')
    assert.deepEqual(subscriptions.report().failures, ['easylist', 'easyprivacy'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('enabling and disabling a list writes the choice and drops its rules', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-adblock-'))
  try {
    let changed = 0
    const subscriptions = new AdblockSubscriptions(dir, {
      fetchText: async () => '||ads.example^',
      compile: async (text) => ({ rules: compileRules(text).rules, invalid: 0 }),
      now: () => 1_000
    })
    subscriptions.onChange = () => {
      changed += 1
    }
    subscriptions.setEnabled(['easylist'])
    assert.deepEqual(subscriptions.enabled(), ['easylist'])
    assert.equal(changed, 1)
    await subscriptions.refresh()
    assert.equal(subscriptions.rules().length, 1)
    subscriptions.setEnabled(['easylist', 'unknown-list'])
    assert.deepEqual(subscriptions.enabled(), ['easylist'], 'unknown ids are refused')
    subscriptions.setEnabled(ADBLOCK_LISTS.map((list) => list.id))
    assert.equal(subscriptions.enabled().length, ADBLOCK_LISTS.length)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
