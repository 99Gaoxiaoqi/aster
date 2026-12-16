/**
 * One skill-writing turn, from "write this conversation to a skill" through the card it leaves.
 *
 * The six functions here are one lifecycle: a write claims the exclusive gate, ends whatever run was
 * current, borrows the run's abort controller and status, asks the background model, and either leaves a
 * question card or writes one SKILL.md and leaves a saved card. The store, the writer and the folder are
 * borrowed too: this module owns none of them, so it takes them as getters rather than capturing them at
 * construction time.
 *
 * What stays in `index.ts` is wiring: the RPC calls say which card action was requested, and the host
 * callbacks publish, persist, switch chats and start the next queued turn. `stopSkillRuns` and
 * `undoSavedSkill` stay there as well; they are the removal family, not this write pipeline.
 */
import type { AgentState } from '../shared/types'
import type { SkillSchedule } from '../shared/skill-file'
import type { ChatRecord } from './chat-store'
import { conversationForSkill } from './skill-context'
import { planSkillFolder } from './skill-folder'
import type { SkillStore } from './skill-store'
import { session } from './session-state'
import { savedSkillCard } from './skill-undo'
import { skillWriteIsCurrent } from './skill-write-gate'
import { normaliseSite, parseSkillFile, renderSkillFile } from '../shared/skill-file'
import { suggestionSkillName } from '../shared/skill-suggestions'
import { listSkills, readSkill } from './tools/impl/skills-catalog'
import { changeSkills } from './site-learning'
import {
  appendMessage,
  attachChat,
  claimExclusive,
  exclusiveConflict,
  patchMessage,
  releaseExclusive,
  setStatus,
  withExclusive
} from './session-owner'
import { skillConversationId } from './engines/cli'
import { setRuntimeError, setRuntimeFailure } from './runtime-error'

/** One card's payload: what was written, and enough to undo or edit it without another store. */
export interface SkillSavedCard {
  action: 'created' | 'updated'
  name: string
  content: string
  previous: string | null
  explanation?: string
  /** True when the wanted folder was taken and the skill was saved under a free one instead. */
  renamedFrom?: boolean
  undone?: boolean
  edited?: boolean
}

interface SkillQuestionCard {
  question: string
  suggested: string
}

/** The background writer this pipeline asks for one skill or one question. */
export interface SkillWriteTurns {
  skillWriter(input: {
    conversation: string
    existing: string
    conversationId: string
    signal: AbortSignal
    answer: string | undefined
  }): Promise<unknown>
}

/**
 * The host owns the values that must remain single in `index.ts`: the run token/controller, the session
 * publication path, the chat switcher, and the two already-created services. The split is deliberate:
 * this module owns the write lifecycle, while the entry point owns when a state change is published.
 */
export interface SkillWriteHost {
  endCurrentRun(): void
  /** Create and install the run's controller; return the signal this write follows. */
  startAbortController(): AbortSignal
  setEffortAdjusted(adjusted: boolean): void
  emitState(): void
  persistChat(): void
  currentState(): AgentState
  continueQueue(): void
  selectForChat(record: ChatRecord): void
  store: SkillStore
  turns: SkillWriteTurns
}

export interface SkillWrite {
  writeFromChat(chatId: string, answer?: string, schedule?: SkillSchedule): Promise<AgentState>
  answerQuestion(messageId: string, answer: string): Promise<AgentState>
  editCard(messageId: string, content: string): Promise<AgentState>
}

/**
 * A skill write is a model turn, so it joins the conversation's one run: it bumps the generation,
 * owns the abort controller, and is therefore stoppable by the same Stop. A second write (or a prompt)
 * while one is running is refused at `beginSkillWrite` rather than answering over the top of it.
 */
function beginSkillWrite(host: SkillWriteHost): { token: string; signal: AbortSignal } {
  claimExclusive('skill-write')
  host.endCurrentRun()
  const signal = host.startAbortController()
  setStatus('running', 'beginSkillWrite: the write owns the session until it settles')
  setRuntimeError(undefined)
  host.setEffortAdjusted(false)
  host.emitState()
  return { token: session.generationToken, signal }
}

/** Bring the chat a skill belongs to on screen without the running guard `openChat` rightly has. */
function showChatForSkill(host: SkillWriteHost, id: string): void {
  if (session.chat?.id === id) return
  if (!session.chats) throw new Error('Chat storage is not configured.')
  host.persistChat()
  const loaded = session.chats.load(id)
  if (loaded === null) throw new Error('找不到这段对话。')
  attachChat(loaded)
  session.selectionRevision++
  host.selectForChat(loaded)
  // The queue belongs to the agent, not to the chat being loaded: a message typed while the skill
  // was being written must still be answered after this run.
}

async function runSkillWrite(
  host: SkillWriteHost,
  chatId: string,
  answer: string | undefined,
  token: string,
  signal: AbortSignal,
  schedule?: SkillSchedule
): Promise<AgentState> {
  if (!session.chats) throw new Error('Chat storage is not configured.')
  const record = session.chats.load(chatId)
  if (record === null) throw new Error('找不到这段对话。')
  const directory = host.store.directory()
  try {
    const existing = await host.store.describeExistingSkills()
    if (!skillWriteIsCurrent(token, session.generationToken)) return host.currentState()
    const conversationId = skillConversationId(record.id)
    const response = await host.turns.skillWriter({
      conversation: conversationForSkill(record.messages),
      existing: existing.text,
      conversationId,
      signal,
      answer
    })
    // Stop may have landed while the model was answering. A stopped write publishes nothing: no card,
    // no error, no status flip - `stop()` already said what happened.
    if (!skillWriteIsCurrent(token, session.generationToken)) return host.currentState()
    const card = response !== null && typeof response === 'object' && !Array.isArray(response)
      ? (response as Record<string, unknown>)
      : null
    const question = card?.question
    if (question !== null && typeof question === 'object' && !Array.isArray(question)) {
      const fields = question as Record<string, unknown>
      const text = typeof fields.text === 'string' ? fields.text.trim() : ''
      if (text === '') throw new Error('模型没有写出问题，请重试。')
      const suggested = typeof fields.suggested === 'string' ? fields.suggested.trim() : ''
      showChatForSkill(host, record.id)
      appendMessage({
        id: crypto.randomUUID(),
        role: 'assistant',
        text: '',
        kind: 'skill-question',
        result: { question: text, suggested } satisfies SkillQuestionCard,
        status: 'done',
        startedAt: Date.now(),
        endedAt: Date.now()
      })
      setStatus('idle', 'skill write: the question is on the card, nothing is running while it waits')
      host.persistChat()
      host.emitState()
      host.continueQueue()
      return host.currentState()
    }

    const skill = card?.skill
    if (skill === null || typeof skill !== 'object' || Array.isArray(skill)) {
      throw new Error('模型没有返回可保存的技能，请重试。')
    }
    const fields = skill as Record<string, unknown>
    const instructions = typeof fields.instructions === 'string' ? fields.instructions.trim() : ''
    const name = typeof fields.name === 'string' && fields.name.trim() !== '' ? fields.name.trim() : ''
    if (name === '' || instructions === '') throw new Error('模型返回的技能不完整，请重试。')
    const declared = typeof fields.replaces === 'string' ? fields.replaces.trim() : ''
    showChatForSkill(host, record.id)
    // The folder choice and the write share `changeSkills`, the same lock site learning and the offer save
    // take: two writers must never make the same new skill, and the chat path is the third writer.
    const written = await changeSkills(directory, async () => {
      // Listed inside the lock, so the choice is made against the folder as it is now, not as it was when
      // the prompt was built.
      const onDisk = (await listSkills(directory).catch(() => [])).map((entry) => entry.name)
      const plan = planSkillFolder({ declared, name, existing: onDisk }, suggestionSkillName)
      const folder = plan.id
      // Only a declared replacement has anything to keep: a new folder's Undo deletes it, and a snapshot of
      // somebody else's skill would make Undo overwrite it.
      const previous = plan.mode === 'replace'
        ? await readSkill(directory, folder).catch((error: unknown) => {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
            throw error
          })
        : null
      const previousMeta = previous === null ? null : parseSkillFile(previous).meta
      const sites = Array.isArray(fields.sites)
        ? fields.sites.filter((site): site is string => typeof site === 'string').map(normaliseSite).filter((site) => site !== '')
        : previousMeta?.sites ?? []
      const content = renderSkillFile(
        {
          name,
          description: typeof fields.description === 'string' ? fields.description : previousMeta?.description ?? '',
          version: previousMeta?.version ?? '1',
          ...(previousMeta?.source === undefined ? {} : { source: previousMeta.source }),
          sites,
          ...(previousMeta?.icon === undefined ? {} : { icon: previousMeta.icon }),
          inputs: previousMeta?.inputs ?? parseSkillFile(instructions).meta.inputs,
          // A run that asked for a habit replaces it; a plain save keeps whatever the file had.
          ...(schedule !== undefined
            ? { schedule }
            : previousMeta?.schedule === undefined
              ? {}
              : { schedule: previousMeta.schedule })
        },
        parseSkillFile(instructions).body
      )
      // Use the directory that also took the lock: a live getter may have moved by now.
      await host.store.saveSkillFile(folder, content, directory)
      return { folder, previous, content, renamed: plan.mode === 'create' && plan.renamed }
    })
    if (!skillWriteIsCurrent(token, session.generationToken)) return host.currentState()
    const { folder, previous, content, renamed } = written
    appendMessage({
      id: crypto.randomUUID(),
      role: 'assistant',
      text: '',
      kind: 'skill-saved',
      result: {
        ...savedSkillCard(folder, previous, content),
        ...(renamed ? { renamedFrom: true } : {}),
        ...(typeof fields.explanation === 'string' && fields.explanation.trim() !== ''
          ? { explanation: fields.explanation.trim() }
          : {})
      } satisfies SkillSavedCard,
      status: 'done',
      startedAt: Date.now(),
      endedAt: Date.now()
    })
    setStatus('idle', 'skill write: the card is written')
    setRuntimeError(undefined)
    host.persistChat()
    host.emitState()
    host.continueQueue()
    return host.currentState()
  } catch (error) {
    if (!skillWriteIsCurrent(token, session.generationToken)) return host.currentState()
    setStatus('error', 'skill write: the write failed')
    setRuntimeFailure(error)
    host.persistChat()
    host.emitState()
    throw error
  }
}

/**
 * Writes the skill for a conversation. Reads the record from disk, so a conversation that was
 * answered by the other engine is written from the same transcript the person sees.
 */
async function writeFromChat(
  host: SkillWriteHost,
  chatId: string,
  answer?: string,
  schedule?: SkillSchedule
): Promise<AgentState> {
  if (!session.chats) throw new Error('Chat storage is not configured.')
  if (session.chats.load(chatId) === null) throw new Error('找不到这段对话。')
  const { token, signal } = beginSkillWrite(host)
  try {
    return await runSkillWrite(host, chatId, answer, token, signal, schedule)
  } finally {
    releaseExclusive('skill-write')
  }
}

async function answerQuestion(host: SkillWriteHost, messageId: string, answer: string): Promise<AgentState> {
  const conflict = exclusiveConflict('skill-write')
  if (conflict !== null) throw new Error(conflict)
  const message = session.transcript.find((entry) => entry.id === messageId && entry.kind === 'skill-question')
  if (message === undefined) throw new Error('这个问题已经不在对话里了。')
  const text = answer.trim()
  if (text === '') throw new Error('先填一个答案。')
  if (!session.chat) throw new Error('Chat storage is not configured.')
  appendMessage({
    id: crypto.randomUUID(),
    role: 'user',
    text,
    startedAt: Date.now()
  })
  host.persistChat()
  host.emitState()
  const chatId = session.chat.id
  const { token, signal } = beginSkillWrite(host)
  try {
    return await runSkillWrite(host, chatId, text, token, signal)
  } finally {
    releaseExclusive('skill-write')
  }
}

/**
 * Edit a saved skill from its card. `card.content` becomes what this card last wrote - the value
 * Undo compares against to detect a change the card did not make; the snapshot to restore is
 * `card.previous`, and Undo writes that, never `content` back again.
 */
async function editCard(host: SkillWriteHost, messageId: string, content: string): Promise<AgentState> {
  return withExclusive('skill-edit', async () => {
    const message = session.transcript.find((entry) => entry.id === messageId && entry.kind === 'skill-saved')
    if (message === undefined || typeof message.result !== 'object' || message.result === null) {
      throw new Error('这张卡片已经不在对话里了。')
    }
    const card = message.result as Partial<SkillSavedCard>
    if (typeof card.name !== 'string' || typeof card.content !== 'string') throw new Error('这张卡片没有可编辑的技能。')
    if (content.trim() === '') throw new Error('技能不能是空的。')
    await host.store.saveSkillFile(card.name, content)
    patchMessage(messageId, { result: { ...card, content, edited: true } })
    host.persistChat()
    host.emitState()
    return host.currentState()
  })
}

/** Build the five-method pipeline around the entry point's single run and publication paths. */
export function createSkillWrite(host: SkillWriteHost): SkillWrite {
  return {
    writeFromChat: (chatId, answer, schedule) => writeFromChat(host, chatId, answer, schedule),
    answerQuestion: (messageId, answer) => answerQuestion(host, messageId, answer),
    editCard: (messageId, content) => editCard(host, messageId, content)
  }
}
