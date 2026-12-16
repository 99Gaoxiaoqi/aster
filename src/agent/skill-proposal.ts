/**
 * The proposal pipeline: one request in, one of four outcomes out.
 *
 * `offerSkillFromRequest` used to live in the entry point, where nothing could import it (that file
 * throws without an Electron parent port), so the four-outcome contract had no behaviour test at all -
 * `shared/skill-offer.ts` declares the outcomes, three other processes consume them, and the only
 * producer was unreadable from a test. This module is that producer with its two inputs passed in:
 * the background turns it spends and the skills folder it writes to.
 *
 * The prompt and the parser stay together on purpose. `skillWriter`'s prompt lives in
 * `background-turn.ts` because its parser lives in `runSkillWrite`; here the JSON shape the prompt
 * promises is parsed twelve lines below it, and splitting them is how a contract and its reader drift.
 */
import { normaliseSite, parseSkillFile, renderSkillFile, type SkillSchedule } from '../shared/skill-file'
import { sanitizeSkillSchedule } from '../shared/skill-schedule'
import { suggestionSkillName } from '../shared/skill-suggestions'
import type { OfferedSkill } from '../shared/skill-offer'
import { TimeoutError } from './with-timeout'
import { LOCAL_SKILLS_NOT_CONFIGURED } from './skill-errors'
import { occurrenceEvidence, suggestDescription, type EvidenceChats, type SkillStore } from './skill-store'

/** The one turn shape this pipeline spends: a prompt in, the model's answer (unvalidated) out. */
export interface ProposalTurns {
  offerWriter(prompt: string): Promise<unknown>
}

export interface ProposalRequest {
  text: string
  site?: string
  count: number
  chats: string[]
  schedule?: SkillSchedule
}

export interface SkillProposals {
  /**
   * `chats` is a parameter rather than a port for the same reason `occurrenceEvidence` takes it that
   * way: the evidence already exists in chat storage and this pipeline never owns it.
   */
  offerFromRequest(params: ProposalRequest, chats: EvidenceChats | null): Promise<OfferedSkill>
}

export function createSkillProposals(deps: { turns: ProposalTurns; store: SkillStore }): SkillProposals {
  const { turns, store } = deps

  const offerFromRequest = async (params: ProposalRequest, chats: EvidenceChats | null): Promise<OfferedSkill> => {
    // Before the turn, not after: an unconfigured agent must refuse without spending a model call.
    if (store.directory() === '') throw new Error(LOCAL_SKILLS_NOT_CONFIGURED)
    const text = params.text.trim()
    if (text === '') throw new Error('这个建议没有内容。')
    const existing = await store.describeExistingSkills().catch(() => ({ text: '', names: [] as string[] }))
    const evidence = occurrenceEvidence(chats, params.chats, text)
    const prompt = [
      `Someone asked their browser agent for the same thing ${Math.max(1, params.count)} times${params.site === undefined || params.site === '' ? '' : ` on ${params.site}`}, in their own words: "${text}"`,
      '',
      'The conversations below are the evidence. Turn them into ONE skill for next time: what the goal is, the steps that actually worked, and what a good result looks like. Keep only what the conversations prove; leave out personal data and anything that was true only once.',
      '',
      'If the occurrences are not really one task - the goal, the steps or the wanted result differ - answer {"notOne":true} and write nothing.',
      '',
      'Otherwise answer JSON only:',
      '{"skill":{"name":"…","description":"…","sites":["host"],"instructions":"# …"}}',
      '',
      `Existing skills:\n${existing.text === '' ? '(none)' : existing.text}`,
      '',
      evidence === '' ? '' : `Evidence:\n${evidence}`
    ].filter((line) => line !== '').join('\n')
    let answer: unknown
    try {
      answer = await turns.offerWriter(prompt)
    } catch (error) {
      // Only the deadline is answered here. Everything else - a provider that refuses, a model that
      // returns nothing usable - keeps throwing down the path it always took, because "it broke" and
      // "it was too slow" are different sentences and only the second one means "try again shortly".
      if (error instanceof TimeoutError) {
        return { outcome: 'timedOut', seconds: Math.round(error.milliseconds / 1000) }
      }
      throw error
    }
    const card = answer !== null && typeof answer === 'object' && !Array.isArray(answer)
      ? (answer as Record<string, unknown>)
      : null
    if (card !== null && card.notOne === true) return { outcome: 'notOne' }
    const skill = card?.skill
    if (skill === null || typeof skill !== 'object' || Array.isArray(skill)) {
      // Answered, but not with a skill: an outcome, not a thrown error. The renderer cannot tell two
      // failures apart by message alone (and a code put on an Error does not survive IPC), so the shape
      // of the answer is what carries the difference.
      return { outcome: 'badOutput' }
    }
    const fields = skill as Record<string, unknown>
    const instructions = typeof fields.instructions === 'string' ? fields.instructions.trim() : ''
    const name = typeof fields.name === 'string' && fields.name.trim() !== '' ? fields.name.trim() : suggestionSkillName(text)
    if (instructions === '') return { outcome: 'badOutput' }
    const sites = Array.isArray(fields.sites)
      ? fields.sites.filter((site): site is string => typeof site === 'string').map(normaliseSite).filter((site) => site !== '')
      : params.site === undefined || params.site === ''
        ? []
        : [normaliseSite(params.site)]
    const description = typeof fields.description === 'string' ? fields.description.trim() : suggestDescription(text)
    const schedule = sanitizeSkillSchedule(params.schedule)
    const parsed = parseSkillFile(instructions)
    const content = renderSkillFile(
      {
        name,
        description,
        sites,
        inputs: parsed.meta.inputs,
        ...(schedule === undefined ? {} : { schedule })
      },
      parsed.body
    )
    const id = await store.create(content, name)
    return { outcome: 'saved', name: id, description, sites }
  }

  return { offerFromRequest }
}
