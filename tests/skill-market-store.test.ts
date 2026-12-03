/**
 * @kind regression
 *
 * The reconciliation between the market and the skills folder: add, update, refuse to overwrite an edit,
 * and keep the last copy when the fetch fails. Tested with a fake index and a real store on a temp dir,
 * because the failure this guards against is a file write, not a calculation.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { SkillMarket, type MarketSkills } from '../src/main/skill-market.js'
import { parseSkillFile } from '../src/shared/skill-file.js'

class FakeSkills implements MarketSkills {
  files = new Map<string, string>()
  list() {
    return [...this.files.keys()].sort().map((name) => ({ name, file: `${name}.md`, updatedAt: 0 }))
  }
  read(name: string): string {
    const content = this.files.get(name)
    if (content === undefined) throw new Error('missing')
    return content
  }
  save(name: string, content: string) {
    this.files.set(name, content)
    return { name, file: `${name}.md`, updatedAt: 0 }
  }
  handEdit(name: string, content: string): void {
    this.files.set(name, content)
  }
}

const index = (version: string) => JSON.stringify({
  version: 1,
  skills: [
    {
      id: 'digest',
      name: 'Daily digest',
      description: 'Summarise the front page',
      version,
      sites: ['news.example.com'],
      instructions: '# Daily digest\n\nRead the front page.'
    }
  ]
})

const withStore = (run: (store: SkillMarket, skills: FakeSkills, dir: string) => Promise<void> | void): (() => Promise<void>) => async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-market-'))
  try {
    const skills = new FakeSkills()
    const store = new SkillMarket({
      file: join(dir, 'market.json'),
      skills,
      now: () => 1_000,
      fetchText: async () => index('1.0.0')
    })
    await run(store, skills, dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('with no URL the market is disabled, not empty-with-an-error', async () => {
  await withStore((store) => {
    const view = store.view('')
    assert.equal(view.enabled, false)
    assert.deepEqual(view.entries, [])
  })()
})

test('a fetch fills the market; adding writes a skill with its metadata', withStore(async (store, skills) => {
  const view = await store.refresh('https://example.com/index.json')
  assert.equal(view.entries.length, 1)
  assert.equal(view.entries[0]?.state, 'add')
  assert.equal(view.fetchedAt, 1_000)
  assert.equal(store.add('digest').ok, true)
  const written = skills.read('digest')
  const parsed = parseSkillFile(written)
  assert.equal(parsed.meta.version, '1.0.0')
  assert.deepEqual(parsed.meta.sites, ['news.example.com'])
  assert.equal(store.view('https://example.com/index.json').entries[0]?.state, 'added')
}))

test('an untouched copy updates without asking', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-market-'))
  try {
    const skills = new FakeSkills()
    let version = '1.0.0'
    const store = new SkillMarket({
      file: join(dir, 'market.json'),
      skills,
      now: () => 1_000,
      fetchText: async () => index(version)
    })
    await store.refresh('https://example.com/index.json')
    store.add('digest')
    version = '1.1.0'
    await store.refresh('https://example.com/index.json')
    assert.equal(store.view('https://example.com/index.json').entries[0]?.state, 'update')
    assert.deepEqual(store.autoUpdate('https://example.com/index.json'), ['digest'])
    assert.equal(parseSkillFile(skills.read('digest')).meta.version, '1.1.0')
    assert.equal(store.view('https://example.com/index.json').entries[0]?.state, 'added')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a hand-edited copy asks before an update replaces it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-market-'))
  try {
    const skills = new FakeSkills()
    let version = '1.0.0'
    const store = new SkillMarket({
      file: join(dir, 'market.json'),
      skills,
      now: () => 1_000,
      fetchText: async () => index(version)
    })
    await store.refresh('https://example.com/index.json')
    store.add('digest')
    skills.handEdit('digest', `${skills.read('digest')}\nmy own note\n`)
    version = '1.1.0'
    await store.refresh('https://example.com/index.json')
    assert.equal(store.view('https://example.com/index.json').entries[0]?.state, 'confirm')
    const refused = store.update('digest', false)
    assert.equal(refused.state, 'confirm')
    assert.match(skills.read('digest'), /my own note/)
    const forced = store.update('digest', true)
    assert.equal(forced.ok, true)
    assert.doesNotMatch(skills.read('digest'), /my own note/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a failed fetch keeps the last good copy and says why', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'aster-market-'))
  try {
    const skills = new FakeSkills()
    let fail = false
    const store = new SkillMarket({
      file: join(dir, 'market.json'),
      skills,
      now: () => 1_000,
      fetchText: async () => {
        if (fail) throw new Error('offline')
        return index('1.0.0')
      }
    })
    await store.refresh('https://example.com/index.json')
    fail = true
    const view = await store.refresh('https://example.com/index.json')
    assert.equal(view.entries.length, 1)
    assert.equal(view.fetchedAt, 1_000)
    assert.equal(view.error, 'offline')
    // A second store reads the cache from disk, offline: the page opens with content after a restart.
    const reopened = new SkillMarket({ file: join(dir, 'market.json'), skills, fetchText: async () => { throw new Error('offline') } })
    assert.equal(reopened.view('https://example.com/index.json').entries.length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
