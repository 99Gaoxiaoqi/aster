/**
 * @kind regression
 *
 * What a finished run is allowed to teach, and what it is not.
 *
 * The parts worth pinning are the ones that would fail silently: a transcript that quietly read
 * somebody's browsing history, a budget that spent after it was exhausted, two chats whose notes
 * overwrote each other, and a stale line that outlived the site fact it described. Each test below
 * is one of those boundaries, driven through the module's public surface with a mock model, so no
 * request leaves this process.
 */
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after } from 'node:test'

import {
  changeSkills,
  DAILY_TOKENS,
  dropStale,
  estimateTokens,
  finishJob,
  learnFromRun,
  MAX_TRANSCRIPT,
  pagesFromRun,
  queueSiteJob,
  readJobs,
  runTranscript,
  SITE_SYSTEM,
  takeJob,
  type RunMessage
} from '../src/agent/site-learning'
import { localDate } from '../src/shared/activity'
import { renderSkillFile } from '../src/shared/skill-file'

const DAY = new Date('2026-12-06T12:00:00')
const TODAY = localDate(DAY.getTime())

const directories: string[] = []
const temp = (): string => {
  const directory = mkdtempSync(join(tmpdir(), 'aster-site-'))
  directories.push(directory)
  return directory
}
after(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true })
})

const tool = (
  name: string,
  args: unknown,
  result: unknown,
  status: 'done' | 'error' = 'done'
): RunMessage => ({ role: 'tool', text: '', toolName: name, args, result, status })

const page = (url: string, index = 0): RunMessage =>
  tool('fetch_page', { url }, { url, text: `content ${index}` })

const putSkill = (directory: string, id: string, sites: string[], instructions: string): void => {
  mkdirSync(join(directory, id), { recursive: true })
  writeFileSync(
    join(directory, id, 'SKILL.md'),
    renderSkillFile({ name: id, description: `${id} notes`, sites, inputs: [] }, instructions),
    'utf8'
  )
}

const skillBody = (directory: string, id: string): string => {
  const content = readFileSync(join(directory, id, 'SKILL.md'), 'utf8')
  return content.slice(content.indexOf('---', 3) + 3).trim()
}

const answer = (sites: Record<string, string>, jobs: unknown[] = []): string =>
  '```json\n' + JSON.stringify({ sites, jobs }) + '\n```'

test('the transcript keeps the request, each call and result, and counts failures', () => {
  const messages: RunMessage[] = [
    { role: 'user', text: 'find the price' },
    { role: 'assistant', text: 'Looking.' },
    tool('fetch_page', { url: 'https://shop.example/item' }, { url: 'https://shop.example/item', text: 'price   42' }),
    tool('read_tab', { tabId: 3 }, undefined, 'error'),
    { role: 'assistant', text: 'The price is 42.' }
  ]
  const run = runTranscript(messages)
  assert.equal(run.calls, 2)
  assert.equal(run.failed, 1)
  assert.match(run.text, /USER: find the price/)
  assert.match(run.text, /CALL fetch_page:/)
  assert.match(run.text, /RESULT: .*price 42/, 'whitespace in a result is collapsed')
  assert.match(run.text, /FAILED: /)
  assert.match(run.text, /AGENT: The price is 42/)
})

test('a long run keeps its two ends, and every result is cut', () => {
  const messages: RunMessage[] = [{ role: 'user', text: 'head-marker' }]
  for (let index = 0; index < 60; index += 1) {
    messages.push(
      tool(
        'fetch_page',
        { url: `https://site${index}.example/page`, filler: 'a'.repeat(2000) },
        index === 59 ? 'tail-marker' : 'x'.repeat(5000)
      )
    )
  }
  const run = runTranscript(messages)
  assert.ok(run.text.length <= MAX_TRANSCRIPT + 10, `transcript is ${run.text.length} characters`)
  assert.match(run.text, /head-marker/, 'the beginning survives')
  assert.match(run.text, /tail-marker/, 'the end survives')
  assert.ok(run.text.indexOf('tail-marker') > run.text.indexOf('head-marker'))
  const resultLine = run.text.split('\n').find((line) => line.startsWith('RESULT: x'))
  assert.ok(resultLine !== undefined)
  assert.ok(resultLine.length <= 'RESULT: '.length + 800)
})

test('messages that are not the agent\'s own never reach the transcript or the pages', () => {
  const messages: RunMessage[] = [
    { role: 'user', text: 'do the thing', references: [{ url: 'https://work.example/a' }] },
    { role: 'history', text: 'a page the person visited', references: [{ url: 'https://private.example/' }] },
    { role: 'page', text: 'the open tab', args: { url: 'https://private.example/tab' } },
    tool('fetch_page', { url: 'https://work.example/a' }, { text: 'ok' })
  ]
  const run = runTranscript(messages)
  assert.doesNotMatch(run.text, /private|person visited/)
  assert.equal(run.calls, 1, 'only the agent tool counts')
  const pages = pagesFromRun(messages)
  assert.deepEqual(pages, ['https://work.example/a'])
})

test('a tab merely listed is not a page the run worked on', () => {
  const pages = pagesFromRun([
    tool('list_tabs', {}, [{ url: 'https://someone.example/private' }]),
    tool('read_tab', { tabId: 4 }, { url: 'https://read.example/page', text: 'x' }),
    tool('open_tab', { url: 'https://opened.example/' }, { tabId: 7, url: 'https://opened.example/' })
  ])
  assert.deepEqual(pages.sort(), ['https://opened.example/', 'https://read.example/page'])
})

test('a short run that never failed teaches nothing', async () => {
  const directory = temp()
  let calls = 0
  const written = await learnFromRun({
    skillsDir: directory,
    pages: ['https://shop.example/item'],
    messages: [page('https://shop.example/item'), page('https://shop.example/item', 1)],
    now: DAY,
    interpret: async () => {
      calls += 1
      return answer({})
    }
  })
  assert.deepEqual(written, [])
  assert.equal(calls, 0, 'a run below the threshold must not spend a model call')
})

test('one failed call is enough to learn, even in a short run', async () => {
  const directory = temp()
  let prompt = ''
  putSkill(directory, 'shop', ['shop.example'], '## Overview\nA shop.\n')
  const written = await learnFromRun({
    skillsDir: directory,
    pages: ['https://shop.example/item'],
    messages: [page('https://shop.example/item'), tool('read_tab', { tabId: 1 }, undefined, 'error')],
    now: DAY,
    interpret: async (request) => {
      prompt = request.prompt
      return answer({ 'shop.example': '## Overview\nA shop with a login. (✓ 2026-12-06)' })
    }
  })
  assert.deepEqual(written, ['shop.example'])
  assert.match(prompt, /Sites the agent worked on/)
  assert.match(prompt, /### shop\.example\n## Overview\nA shop\./)
})

test('the notes are rewritten in the skill, with the six-heading system prompt', async () => {
  const directory = temp()
  putSkill(directory, 'shop', ['shop.example'], '## Overview\nOld wording.')
  let system = ''
  const notes = '## Overview\nA shop; sign-in required for orders. (✓ 2026-12-06)\n\n## Pitfalls\nWait for the cart. (✓ 2026-12-06)'
  const written = await learnFromRun({
    skillsDir: directory,
    pages: ['https://www.shop.example/item/1', 'https://shop.example/item/2'],
    messages: [
      page('https://shop.example/item/1'),
      page('https://shop.example/item/2'),
      page('https://shop.example/item/3'),
      page('https://shop.example/item/4')
    ],
    now: DAY,
    interpret: async (request) => {
      system = request.system
      return answer({ 'shop.example': notes })
    }
  })
  assert.deepEqual(written, ['shop.example'])
  assert.equal(skillBody(directory, 'shop'), notes)
  for (const heading of ['Overview', 'Page map', 'How to', 'Endpoints', 'Where the data is', 'Pitfalls']) {
    assert.match(system, new RegExp(`## ${heading}`), `${heading} is part of the prompt`)
  }
  assert.match(system, /Never keep the user's data/)
  assert.match(system, /\(✓ YYYY-MM-DD\)/)
})

test('stale lines and headings left empty go; undated user lines stay', () => {
  const notes = [
    '## Overview',
    'Fresh fact. (✓ 2026-10-01)',
    'Old fact. (✓ 2026-08-01)',
    'A line the person wrote.',
    '',
    '## Pitfalls',
    'Old pitfall. (✓ 2026-01-01)',
    '',
    '## How to',
    'Do it. (✓ 2026-12-01)'
  ].join('\n')
  const kept = dropStale(notes, DAY)
  assert.match(kept, /Fresh fact\./)
  assert.doesNotMatch(kept, /Old fact\./)
  assert.match(kept, /A line the person wrote\./, 'a line with no date was written by the person')
  assert.doesNotMatch(kept, /## Pitfalls/, 'a heading with no surviving line goes')
  assert.match(kept, /## How to/)
})

test('an exhausted day spends nothing; the next day learns again', async () => {
  const directory = temp()
  writeFileSync(join(directory, '.site-learning.json'), JSON.stringify({ day: TODAY, tokens: DAILY_TOKENS }))
  let calls = 0
  const messages = [page('https://shop.example/'), page('https://shop.example/2'), page('https://shop.example/3'), page('https://shop.example/4')]
  assert.deepEqual(
    await learnFromRun({
      skillsDir: directory,
      pages: ['https://shop.example/'],
      messages,
      now: DAY,
      interpret: async () => {
        calls += 1
        return answer({})
      }
    }),
    []
  )
  assert.equal(calls, 0)

  const nextDay = new Date('2026-12-07T12:00:00')
  await learnFromRun({
    skillsDir: directory,
    pages: ['https://shop.example/'],
    messages,
    now: nextDay,
    interpret: async () => {
      calls += 1
      return answer({})
    }
  })
  assert.equal(calls, 1, 'the day guard is per local date')
})

test('what a reply costs is written down, so a runaway cannot spend forever', async () => {
  const directory = temp()
  const messages = [page('https://shop.example/'), page('https://shop.example/2'), page('https://shop.example/3'), page('https://shop.example/4')]
  const reply = answer({ 'shop.example': '## Overview\nKnown. (✓ 2026-12-06)' })
  await learnFromRun({
    skillsDir: directory,
    pages: ['https://shop.example/'],
    messages,
    now: DAY,
    interpret: async (prompt) => {
      assert.equal(prompt.system, SITE_SYSTEM)
      assert.ok(prompt.prompt.length > 0)
      return reply
    }
  })
  const spend = JSON.parse(readFileSync(join(directory, '.site-learning.json'), 'utf8')) as {
    day: string
    tokens: number
    runs: Record<string, number>
  }
  assert.equal(spend.day, TODAY)
  assert.ok(spend.tokens > estimateTokens(reply), 'the prompt and the reply are both spent')
  assert.ok(spend.tokens < DAILY_TOKENS)
  assert.equal(spend.runs['shop.example'], 1)
})

test('changes to one skills folder run one at a time, in order', async () => {
  const directory = temp()
  const order: string[] = []
  const gate = Promise.withResolvers<void>()
  const first = changeSkills(directory, async () => {
    await gate.promise
    order.push('first')
  })
  const second = changeSkills(directory, async () => {
    order.push('second')
  })
  // The second task is queued behind the first, not waiting on a clock: it cannot run until the
  // first resolves.
  await Promise.resolve()
  assert.deepEqual(order, [])
  gate.resolve()
  await Promise.all([first, second])
  assert.deepEqual(order, ['first', 'second'])
})

test('two runs learning at once keep each other\'s lines instead of overwriting', async () => {
  const directory = temp()
  putSkill(directory, 'shop', ['shop.example'], '## Overview\nBase line.')
  const messages = [page('https://shop.example/'), page('https://shop.example/2'), page('https://shop.example/3'), page('https://shop.example/4')]
  let started = 0
  const gate = Promise.withResolvers<void>()
  const bothStarted = gate.promise
  const firstReply = answer({ 'shop.example': '## Overview\nFirst line. (✓ 2026-12-06)' })
  const secondReply = answer({ 'shop.example': '## Overview\nSecond line. (✓ 2026-12-06)' })
  const run = (reply: string): Promise<string[]> =>
    learnFromRun({
      skillsDir: directory,
      pages: ['https://shop.example/'],
      messages,
      now: DAY,
      interpret: async () => {
        started += 1
        if (started === 2) gate.resolve()
        await bothStarted
        return reply
      }
    })
  const first = run(firstReply)
  const second = run(secondReply)
  await Promise.all([first, second])
  const notes = skillBody(directory, 'shop')
  assert.match(notes, /First line\./)
  assert.match(notes, /Second line\./)
})

test('a site\'s notes cover its subdomains, and a new site gets its own skill', async () => {
  const directory = temp()
  putSkill(directory, 'example', ['example.com'], '## Overview\nParent.')
  let prompt = ''
  const written = await learnFromRun({
    skillsDir: directory,
    pages: ['https://app.example.com/dashboard', 'https://news.example/detail/1'],
    messages: [page('https://app.example.com/dashboard'), page('https://news.example/detail/1'), page('https://app.example.com/x'), page('https://app.example.com/y')],
    now: DAY,
    interpret: async (request) => {
      prompt = request.prompt
      return answer({
        'example.com': '## Page map\napp.example.com/dashboard. (✓ 2026-12-06)',
        'news.example': '## Overview\nNews. (✓ 2026-12-06)',
        'unrelated.example': '## Overview\nNot part of this run. (✓ 2026-12-06)'
      })
    }
  })
  assert.deepEqual(written.sort(), ['example.com', 'news.example'])
  assert.equal(skillBody(directory, 'example'), '## Page map\napp.example.com/dashboard. (✓ 2026-12-06)')
  assert.match(skillBody(directory, 'news.example'), /News\./)
  assert.equal(readdirSync(directory).includes('unrelated.example'), false)
  assert.match(prompt, /### app\.example\.com/)
})

test('a host without a dot is not a site learning writes notes for', async () => {
  const directory = temp()
  let calls = 0
  const written = await learnFromRun({
    skillsDir: directory,
    pages: ['http://localhost:3000/app', 'file:///tmp/page.html'],
    messages: [page('http://localhost:3000/app'), page('http://localhost:3000/a'), page('http://localhost:3000/b'), page('http://localhost:3000/c')],
    now: DAY,
    interpret: async () => {
      calls += 1
      return answer({})
    }
  })
  assert.deepEqual(written, [])
  assert.equal(calls, 0)
})

test('the job queue deduplicates, caps the day, retries late, and forgets its origin', () => {
  const directory = temp()
  queueSiteJob(directory, { site: 'a.example', kind: 'recon', task: 'find endpoints' }, TODAY)
  queueSiteJob(directory, { site: 'a.example', kind: 'recon', task: 'find endpoints' }, TODAY)
  assert.equal(readJobs(directory).jobs.length, 1, 'the same job is not queued twice')

  const first = takeJob(directory, TODAY)
  assert.deepEqual(first, { site: 'a.example', kind: 'recon', task: 'find endpoints' })
  assert.equal(takeJob(directory, TODAY), null, 'a tried job waits for its retry window')

  const later = localDate(DAY.getTime() + 20 * 86_400_000)
  assert.deepEqual(takeJob(directory, later), first)
  finishJob(directory, first)
  assert.equal(readJobs(directory).jobs.length, 0)

  for (let index = 0; index < 25; index += 1) {
    queueSiteJob(directory, { site: `site${index}.example`, kind: 'verify', task: `check ${index}` }, TODAY)
  }
  assert.equal(readJobs(directory).jobs.length, 20, 'the oldest jobs go past the cap')
  const capDay = localDate(DAY.getTime() + 40 * 86_400_000)
  for (let index = 0; index < 3; index += 1) assert.notEqual(takeJob(directory, capDay), null)
  assert.equal(takeJob(directory, capDay), null, 'three jobs a day at most')
})

test('a run queues only jobs about a site it worked on', async () => {
  const directory = temp()
  const messages = [page('https://shop.example/'), page('https://shop.example/2'), page('https://shop.example/3'), page('https://shop.example/4')]
  await learnFromRun({
    skillsDir: directory,
    pages: ['https://shop.example/'],
    messages,
    now: DAY,
    interpret: async () =>
      answer({}, [
        { site: 'shop.example', kind: 'recon', task: 'Find the catalogue API.' },
        { site: 'shop.example', kind: 'delete', task: 'not a kind' },
        { site: 'elsewhere.example', kind: 'verify', task: 'not this run' },
        { site: 'shop.example', kind: 'verify', task: '' }
      ])
  })
  const jobs = readJobs(directory).jobs
  assert.equal(jobs.length, 1)
  assert.equal(jobs[0]?.task, 'Find the catalogue API.')
  assert.equal(jobs[0]?.queued, TODAY)
})
