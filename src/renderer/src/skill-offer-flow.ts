/**
 * What happens after an offer is accepted: one press means saved, and the same press runs it once.
 *
 * The decision is split from the buttons because three surfaces (a reply card, the Skills page and the
 * address bar) press the same thing, and the rule for "run now or hand it to the composer" must not
 * drift between them. The shape reading lives in `shared/skill-offer.ts` so it can be tested without a
 * browser; this file adds the two side effects: a file list and a prompt.
 */
import type { SkillListRow } from '../../shared/ipc'
import { needsRunCard } from '../../shared/skill-offer'
import { useShell } from './store'

/**
 * Run a just-saved skill once.
 *
 * The prompt is the same string the composer would send, so the run reads identically in the transcript
 * whether it was pressed here or there. A skill that asks for a required value gets the composer's card
 * instead: there is nowhere to type it here.
 */
export async function runSavedSkill(name: string, text: string): Promise<'prompt' | 'card'> {
  const shell = useShell.getState()
  const rows = await window.aster.skills.list().catch(() => [] as SkillListRow[])
  const row = rows.find((entry) => entry.name === name)
  if (needsRunCard(row)) {
    shell.requestSkillRun({ skill: name })
    shell.setAgentOpen(true)
    return 'card'
  }
  const activeTabId = shell.activeId
  await window.aster.agent.prompt({
    text,
    skill: name,
    ...(activeTabId === null ? {} : { activeTabId })
  })
  shell.setAgentOpen(true)
  return 'prompt'
}
