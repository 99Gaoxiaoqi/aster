/**
 * The skills IPC family: everything the shell can do to a skill.
 *
 * Owns: listing, reading, recording (start/stop/state), saving a recording, deleting, the site-lesson
 * counts beside the folder, revealing the folder, offers, the market, and the suggestions the agent
 * proposes from a conversation.
 *
 * Does not own: what a skill *is* or how it is parsed (`shared/skill-file.ts`, `skills-store.ts`), what
 * recording means (`skill-record-session.ts`), the market's own fetch and validation (`skill-market.ts`),
 * or the suggestion pass (`skill-suggestions.ts`). Two channel names in here break the family prefix on
 * purpose or by history - `aster:skill:record` (singular, the one recording row) and
 * `RECORD_STEP_CHANNEL` (a page reporting a recorded step). They belong to this family by subject, not
 * by prefix.
 *
 * Why `RECORD_STEP_CHANNEL` is `ipcMain.on` and not `handle`: a page relays a step it just took. There is
 * nothing to answer - `push` either accepts the step or refuses it - and the page must not wait on the
 * main process to finish an action it has already performed. Same rule as the selection bar and the
 * quick-look link report: one-way facts use `on`, questions use `handle`.
 *
 * Registration order matters in one direction only: this must run before any renderer can send, which
 * holds because `registerIpc()` runs inside the same synchronous stretch as the first page load. See
 * the note at that call site.
 */

import { ipcMain, shell } from 'electron'
import { handleIpc } from '../ipc-handle'
import { join } from 'node:path'

import type { MarketView } from '../../shared/skill-market'
import type { SkillOfferRequest } from '../../shared/skill-offer'
import { RECORD_STEP_CHANNEL } from '../../shared/record-protocol'
import { sanitizeSkillSchedule } from '../../shared/skill-schedule'
import { parseSkillFile } from '../../shared/skill-file'
import type { AgentHost } from '../agent-host'
import type { BrowserManager } from '../browser-manager'
import type { WindowKind } from '../../shared/window-model'
import { readJsonFile } from '../store-file'
import { recordedStepCount } from '../skill-recorder'
import type { SkillMarket } from '../skill-market'
import type { SkillRecorderSession } from '../skill-record-session'
import type { SettingsStore } from '../settings-store'
import { siteLessons } from '../site-lessons'
import type { SkillsStore } from '../skills-store'
import type { SkillSuggestions } from '../skill-suggestions'

export interface SkillsIpcDeps {
  /** The active profile's skill store, read per call: a future profile switch must not freeze it. */
  skills: () => SkillsStore | null
  recorder: () => SkillRecorderSession | null
  /** The managers whose pages currently have the capture script on. */
  recordingWindows: () => Iterable<BrowserManager>
  agent: () => AgentHost | null
  suggestions: () => SkillSuggestions | null
  market: () => SkillMarket | null
  settings: () => SettingsStore | null
  /** Which window an invoke came from, so a private one is refused the same way it is refused elsewhere. */
  contextOfEvent: (event: Electron.IpcMainInvokeEvent) => { readonly kind: WindowKind } | null
  broadcast: (event: unknown) => void
  /** The data directory. The two paths this family owns (`skills/`, `skills/.site-learning.json`) hang off it. */
  userDataDir: () => string
}

export const registerSkillsIpc = (deps: SkillsIpcDeps): void => {
const skillRows = () =>
  (deps.skills()?.list() ?? []).map((row) => {
    let content = ''
    try {
      content = deps.skills()?.read(row.name) ?? ''
    } catch {
      content = ''
    }
    const parsed = parseSkillFile(content)
    return {
      ...row,
      description: parsed.meta.description ?? '',
      version: parsed.meta.version ?? '',
      sites: parsed.meta.sites,
      inputs: parsed.meta.inputs,
      ...(parsed.meta.icon === undefined ? {} : { icon: parsed.meta.icon })
    }
  })
handleIpc('aster:skills:list', ['shell'], () => skillRows())
handleIpc('aster:skills:read', ['shell'], (_event, name: string) => deps.skills()?.read(name) ?? '')
// One place that follows the session into the windows: page capture is on exactly while a recording is open.
const applyRecordCapture = (on: boolean): void => {
  for (const manager of deps.recordingWindows()) manager.setRecordingCapture(on)
}
handleIpc('aster:skill:record', ['shell'], (_event, request: { op: 'start' | 'stop' | 'cancel' | 'state' }) => {
  const state = deps.recorder()?.handle(request?.op) ?? { recording: false, steps: [] }
  applyRecordCapture(state.recording)
  return state
})
// The menu's and palette's one row: recording if it is not, stopping it if it is. A `start` that
// resets a recording already open would silently throw away the steps the person just took.
handleIpc('aster:skills:record', ['shell'], (event) => {
  // A private window does not record: its pages never get the capture script and its visits are never reported,
  // so a recording started there would open, capture nothing, and hand back an empty skill as if the person had
  // done nothing. Kaze refuses to start in a private window for the same reason.
  const context = deps.contextOfEvent(event)
  if (context !== null && context.kind !== 'regular') return deps.recorder()?.handle('state') ?? { recording: false, steps: [] }
  const recording = deps.recorder()?.handle('state').recording === true
  const state = deps.recorder()?.handle(recording ? 'stop' : 'start') ?? { recording: false, steps: [] }
  // Page capture follows the recording: on when it opens, off when it closes. The manager keeps the flag,
  // because it is the one that can reach a page's isolated world and knows which tabs are private.
  applyRecordCapture(state.recording)
  return state
})
handleIpc('aster:skills:save', ['shell'], (_event, input: { name: string; content: string }) => {
  // A recording whose steps never reached its renderer can still be handed to this door - the panel is one
  // caller, not the only one. A file with a replay block and no steps reads as a working skill that does
  // nothing when run, so it is refused here rather than discovered later; a hand-written skill has no replay
  // block and is saved exactly as written. The refusal is logged, because "the save did nothing" is the one
  // outcome nobody can debug from the interface.
  const steps = recordedStepCount(input.content)
  if (steps === 0) {
    console.warn(`[skills] refused to save "${input.name}": the recording has no steps`)
    return null
  }
  return deps.skills()?.save(input.name, input.content)
})
handleIpc('aster:skills:delete', ['shell'], async (_event, name: string) => {
  // Stop first, then delete: a run still reading the file would report an ENOENT to somebody who has
  // just said they do not want it. The stop has its own 2s ceiling, so this cannot wedge the button.
  await deps.agent()?.stopSkillRuns(name).catch(() => undefined)
  return deps.skills()?.remove(name) ?? false
})
// One recorded action from a page. The relay cannot know whether a recording is open - that is this
// process's answer - and `push` refuses a step whose shape the recorder does not accept, so a page that
// reports something odd costs one refused step rather than a crashed recording.
ipcMain.on(RECORD_STEP_CHANNEL, (_event, step: unknown) => {
  if (typeof step !== 'object' || step === null) return
  deps.recorder()?.push(step as Parameters<SkillRecorderSession['push']>[0])
})
// What the agent learned about sites: the learned rows are site skills, and the number of runs that
// taught each is the counter beside the folder (`.site-learning.json`, written by the learning pass).
handleIpc('aster:skills:lessons', ['shell'], () => {
  const store = deps.skills()
  if (store === null) return []
  const spendFile = join(deps.userDataDir(), 'skills', '.site-learning.json')
  const spend = readJsonFile<{ runs: Record<string, number> }>(
    spendFile,
    (raw) => {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { runs: {} }
      const source = 'runs' in raw ? raw.runs : undefined
      const runs: Record<string, number> = {}
      if (source !== null && typeof source === 'object' && !Array.isArray(source)) {
        for (const [host, count] of Object.entries(source as Record<string, unknown>)) {
          if (typeof count === 'number' && Number.isFinite(count) && count > 0) runs[host] = count
        }
      }
      return { runs }
    },
    { runs: {} }
  ).value
  return siteLessons(
    skillRows().map((row) => ({
      name: row.name,
      file: row.file,
      updatedAt: row.updatedAt,
      description: row.description,
      sites: row.sites
    })),
    spend.runs
  )
})
// The folder is the skills page's own: newest written first is its list, and a person may want to
// put a file there by hand. Electron returns the failure as a string, empty when it opened.
handleIpc('aster:skills:reveal', ['shell'], () => shell.openPath(join(deps.userDataDir(), 'skills')))
// An offer with no conversation to hang a card on: the background writer reads the evidence, and a
// saved skill spends the offer in the same step.
handleIpc('aster:skills:offer', ['shell'], async (_event, input: SkillOfferRequest) => {
  const agentHost = deps.agent()
  if (agentHost === null) throw new Error('The agent is not running.')
  const schedule = sanitizeSkillSchedule(input?.schedule)
  const offered = await agentHost.offerSkill({
    text: String(input?.text ?? ''),
    ...(typeof input?.site === 'string' && input.site !== '' ? { site: input.site } : {}),
    count: typeof input?.count === 'number' && Number.isFinite(input.count) ? input.count : 1,
    chats: Array.isArray(input?.chats) ? input.chats.filter((id): id is string => typeof id === 'string').slice(0, 3) : [],
    ...(schedule === undefined ? {} : { schedule })
  })
  const view =
    offered.outcome === 'saved' && deps.suggestions() !== null
      ? deps.suggestions()?.accept(input.offerId, offered.name)
      : deps.suggestions()?.view() ?? { offers: [], pending: 0, learnedAt: 0, declined: 0 }
  return { ...offered, view }
})

// ── The market ──────────────────────────────────────────────────────────────────────────────
const marketUrl = (): string => deps.settings()?.getSkillsSettings().skillsMarketUrl ?? ''
const marketView = (): MarketView =>
  deps.market()?.view(marketUrl()) ?? { enabled: false, url: '', fetchedAt: null, error: null, entries: [], problems: [] }
handleIpc('aster:skills:market', ['shell'], () => marketView())
handleIpc('aster:skills:marketRefresh', ['shell'], async () => {
  // One read of the handle: the getter would answer a fresh object each call, and a null in the middle
  // of this sequence would be a second decision about the same question.
  const marketStore = deps.market()
  if (marketStore === null) return marketView()
  await marketStore.refresh(marketUrl())
  marketStore.autoUpdate(marketUrl())
  const view = marketStore.view(marketUrl())
  deps.broadcast({ type: 'market', view })
  return view
})
handleIpc('aster:skills:marketAdd', ['shell'], (_event, id: string) => {
  const result = deps.market()?.add(id) ?? { ok: false, state: 'missing', reason: '市场还没准备好' }
  const view = marketView()
  deps.broadcast({ type: 'market', view })
  return { result, view }
})
handleIpc('aster:skills:marketUpdate', ['shell'], (_event, id: string, force: boolean) => {
  const result = deps.market()?.update(id, force === true) ?? { ok: false, state: 'missing', reason: '市场还没准备好' }
  const view = marketView()
  deps.broadcast({ type: 'market', view })
  return { result, view }
})

// ── Suggestions and skills written from a conversation ─────────────────────────────────────
// Asking re-reads the evidence: a panel opened after a reply must see that reply, and the pass is
// cheap (a few chat files) next to the mistake of showing yesterday's offers.
handleIpc('aster:skills:suggestions', ['shell'], async () => {
  const store = deps.suggestions()
  return store === null ? { offers: [], pending: 0, learnedAt: 0, declined: 0 } : store.learn()
})
handleIpc('aster:skills:suggestionDismiss', ['shell'], (_event, id: string) => deps.suggestions()?.dismiss(id) ?? null)
handleIpc('aster:skills:suggestionOffered', ['shell'], (_event, id: string) => deps.suggestions()?.markOffered(id) ?? null)
handleIpc('aster:skills:saveFromChat', ['shell'], async (_event, input: { offerId?: string; chatId: string; schedule?: unknown }) => {
  const state = await deps.agent()?.writeSkill(input.chatId, sanitizeSkillSchedule(input.schedule))
  // Only a save that is the last thing in the transcript spends the offer: a writer that asked its
  // one question must leave the offer in place, and an older card must not be mistaken for it.
  const last = state?.messages.at(-1)
  if (last?.kind === 'skill-saved' && input.offerId !== undefined) {
    const result = last.result as { name?: unknown } | undefined
    if (typeof result?.name === 'string') deps.suggestions()?.accept(input.offerId, result.name)
  }
  return state
})
handleIpc('aster:skills:answer', ['shell'], (_event, input: { messageId: string; answer: string }) =>
  deps.agent()?.answerSkill(input.messageId, input.answer)
)
handleIpc('aster:skills:edit', ['shell'], (_event, input: { messageId: string; content: string }) =>
  deps.agent()?.editSkill(input.messageId, input.content)
)
handleIpc('aster:skills:undo', ['shell'], (_event, messageId: string) => deps.agent()?.undoSkill(messageId))
}

