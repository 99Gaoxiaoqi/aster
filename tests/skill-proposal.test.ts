/**
 * @kind regression
 *
 * #202 moved the four-outcome offer contract out of the entry point. `src/shared/skill-offer.ts`
 * declares `saved | notOne | timedOut | badOutput`, three other processes branch on it (the IPC
 * handler, the chrome view and the skills page), and until this move the only producer lived in a
 * file that throws on import without an Electron parent port - so no test could ever read it.
 *
 * These four cases are the contract itself: one per outcome, each driving the pipeline with a stub
 * turn and a real temp skills folder. If a branch disappears, exactly one of them fails.
 */
import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createSkillStore } from '../src/agent/skill-store'
import { createSkillProposals, type ProposalTurns } from '../src/agent/skill-proposal'
import { TimeoutError } from '../src/agent/with-timeout'

const ROOT = process.env.ASTER_REPO_ROOT ?? ''
if (ROOT === '') throw new Error('the test runner must pass ASTER_REPO_ROOT')

const request = { text: 'compare these two laptops', count: 3, chats: [] as string[] }

const withPipeline = async (
  turn: (prompt: string) => Promise<unknown>,
  run: (pipeline: ReturnType<typeof createSkillProposals>, directory: string) => Promise<void>
): Promise<void> => {
  const directory = mkdtempSync(path.join(tmpdir(), 'skill-proposal-'))
  try {
    const turns: ProposalTurns = { offerWriter: turn }
    const store = createSkillStore(() => directory)
    await run(createSkillProposals({ turns, store }), directory)
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
}

test('saved: an answer with a skill becomes one file, named from the skill and described as asked', async () => {
  await withPipeline(
    async () => ({
      skill: {
        name: 'Compare laptops',
        description: 'Puts two candidates side by side',
        sites: ['Shop.Example.com'],
        instructions: '# Compare laptops\n\nOpen both pages, then compare.'
      }
    }),
    async (pipeline, directory) => {
      const result = await pipeline.offerFromRequest(request, null)

      // The folder keeps the model's own words: `suggestionSkillName` only removes characters a path
      // cannot hold and never slugifies, which is what the entry point did before this move.
      assert.deepEqual(result, {
        outcome: 'saved',
        name: 'Compare laptops',
        description: 'Puts two candidates side by side',
        sites: ['shop.example.com']
      }, 'saved reports the folder it chose and the normalised sites')
      assert.deepEqual(readdirSync(directory), ['Compare laptops'], 'one folder, no temp file left behind')
      const file = readFileSync(path.join(directory, 'Compare laptops', 'SKILL.md'), 'utf8')
      assert.match(file, /^---\nname: "Compare laptops"\n/, 'the rendered file starts with its frontmatter')
      assert.ok(file.includes('# Compare laptops'), 'and the body the model wrote is in there')
      assert.ok(file.endsWith('\n'), 'the shared newline rule still applies through the store')
    }
  )
})

test('notOne: the model may refuse, and then nothing is written', async () => {
  await withPipeline(async () => ({ notOne: true }), async (pipeline, directory) => {
    const result = await pipeline.offerFromRequest(request, null)

    assert.deepEqual(result, { outcome: 'notOne' }, 'a question that never reaches the folder')
    assert.deepEqual(readdirSync(directory), [], 'the refusal writes no folder at all')
  })
})

test('timedOut: only the deadline is answered, and it carries the seconds it waited', async () => {
  await withPipeline(async () => {
    throw new TimeoutError(90_400, 'the background turn ran out of time')
  }, async (pipeline, directory) => {
    const result = await pipeline.offerFromRequest(request, null)

    assert.deepEqual(result, { outcome: 'timedOut', seconds: 90 }, 'rounded to whole seconds')
    assert.deepEqual(readdirSync(directory), [], 'a slow model writes nothing')
  })
})

test('badOutput: an answer that is not a skill is an outcome, not a thrown error', async () => {
  await withPipeline(async () => ({ skill: { name: 'Half an answer' } }), async (pipeline, directory) => {
    const result = await pipeline.offerFromRequest(request, null)

    assert.deepEqual(result, { outcome: 'badOutput' }, 'missing instructions is the bad-output branch')
    assert.deepEqual(readdirSync(directory), [], 'nothing half-written lands on disk')
  })
})

test('an unconfigured agent refuses before it spends the turn', async () => {
  let spent = 0
  const turns: ProposalTurns = {
    offerWriter: async () => {
      spent += 1
      return { notOne: true }
    }
  }
  const pipeline = createSkillProposals({ turns, store: createSkillStore(() => '') })

  await assert.rejects(pipeline.offerFromRequest(request, null), /^Error: Local skills are not configured\.$/)
  assert.equal(spent, 0, 'the guard runs before the model call, as it did in the entry point')
})
