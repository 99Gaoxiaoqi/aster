/**
 * The agent IPC family: the conversation face of the shell onto `AgentHost`.
 *
 * Owns: the 15 `aster:agent:*` channels that start, stop, switch and walk conversations - eleven of
 * them are one forwarding line, and four carry a promise that belongs to main rather than to the host:
 *   prompt        the site and the references come from the sending window's own manager, and a
 *                 private page contributes neither (the note on the handler explains why)
 *   stop          two presence settles, one before the stop lands and one after
 *   chatDelete    the draft folder goes first, the conversation second, the tab owners last
 *   switchEngine  nothing is recorded until the switch has answered
 *
 * Does not own: `AgentHost` itself (`src/agent/`); the MCP channels that share the prefix
 * (`aster:mcp:*`); the draft media channels (`aster:draft:*`); and four channels that used to sit
 * under this prefix and are NOT this family - `aster:agent:presence`, `aster:agent:runTabs`,
 * `aster:agent:closeRunTabs`, `aster:agent:keepRunTabs`. Their owner is the run-tab offer
 * (`runTabsOffer` + `setRunTabsOffer` + `agentRun` in `src/main/index.ts`, closing through
 * `browserRouter`), not the agent host: they answer "which tabs did this run open", a question the
 * host never asks. They keep the prefix by history. When they leave for `ipc/run-tabs.ts`, do not
 * bring them back here - the name was wrong, not the file.
 *
 * The one thread that still runs from here into that offer: a run that starts makes the previous
 * run's offer stale, so `prompt` calls `deps.setRunTabsOffer(null)` and `deps.agentRun.begin(...)`.
 * Both symbols travel with `aster:agent:runTabs|closeRunTabs|keepRunTabs` when that family moves, and
 * this door loses its `setRunTabsOffer` field the same day.
 *
 * Why these nine fields come through the door:
 *   agent, browserRouter, settings   module-level `let`s, assigned during bootstrap, so a value
 *                                    captured at registration would freeze the first profile
 *   broadcast, userDataDir           live wiring of the shell (`broadcast`, `app.getPath('userData')`)
 *   browserFor                       the per-window resolver defined inside `registerIpc`; importing
 *                                    it would mean importing the composition root (cycle)
 *   reconcileRestoredTabOwners       a function of the root's startup path, shared rather than copied
 *   setRunTabsOffer                  the offer's setter (see above)
 *   agentRun                         the run tracker the offer and `prompt` both read
 * Imported directly instead: `siteOfTab` and `withoutPrivateReferences` (`prompt-site`),
 * `rememberEngineSwitch` (`engine-models`), `clearDraftMedia` and `DRAFT_MEDIA_ROOT` (`draft-media`) -
 * five leaf modules with no route back to the root, so a door field for them would only be forwarding.
 *
 * Registration: called from inside `registerIpc()`, in the same synchronous stretch as the first page
 * load (see the note at that call site). Every handler has to exist before a renderer can invoke it.
 */

import { handleIpc } from '../ipc-handle'
import { join } from 'node:path'

import type { PromptRequest } from '../../shared/types'
import type { RunTabsOffer } from '../../shared/agent-run-tabs'
import type { AgentHost } from '../agent-host'
import type { AgentRunTracker } from '../agent-run'
import type { BrowserManager } from '../browser-manager'
import type { BrowserRouter } from '../browser-router'
import { DRAFT_MEDIA_ROOT, clearDraftMedia } from '../draft-media'
import { rememberEngineSwitch } from '../engine-models'
import { siteOfTab, withoutPrivateReferences } from '../prompt-site'
import type { SettingsStore } from '../settings-store'

export interface AgentIpcDeps {
  /** The host, read per call: it is a module-level `let` that exists only after the first window. */
  agent: () => AgentHost | null
  /** Which manager owns the event's window - the tab comes from here, never from `router.listTabs()`. */
  browserFor: (event: Electron.IpcMainInvokeEvent) => BrowserManager | null
  /** Presence settles live on the router, and `stop` calls them on both sides of the stop. */
  browserRouter: () => BrowserRouter | null
  /** Read per call for the same reason as `agent`, and captured once inside `switchEngine`. */
  settings: () => SettingsStore | null
  broadcast: (event: unknown) => void
  /** The data directory; the draft media root this family cleans up hangs off it. */
  userDataDir: () => string
  /** Startup's own reconciliation, reused after a delete: the conversation's tabs must not stay orphaned. */
  reconcileRestoredTabOwners: () => Promise<void>
  /** Clearing a stale run-tab offer when a new run starts. See the header. */
  setRunTabsOffer: (offer: RunTabsOffer | null) => void
  agentRun: AgentRunTracker
}

export function registerAgentIpc(deps: AgentIpcDeps): void {
handleIpc('aster:agent:prompt', ['shell'], (event, request: PromptRequest) => {
  // The site is filled here, not by the renderer: main knows which page the tab has actually loaded,
  // and the suggestion ledger counts requests per site from the record rather than from the message.
  // A private page contributes nothing here - `siteOfTab` is where that promise is kept, because this
  // value is written into the chat file and fed to site learning. The tab comes from the sending
  // window's own manager and never from `router.listTabs()`: the router flattens regular windows
  // only, so it would answer "not private" for exactly the tab this is about and the hostname would
  // quietly go back to being written down. The id itself is the renderer's word: main does not treat
  // it as true just because the panel does not send one today - the same rule as #41 and #49.
  const manager = deps.browserFor(event)
  const tabs = manager?.listTabs() ?? []
  const tab = request?.activeTabId == null ? undefined : tabs.find((entry) => entry.id === request.activeTabId)
  const site = siteOfTab(tab)
  // The same promise, counted separately: a reference chip carries a url and a title, and the panel
  // seeds one for the page the composer was opened on, so a private page would otherwise be written
  // down by that field after `site` was fixed. Dropped whole - an empty reference is still a record.
  const privateIds = new Set(tabs.filter((entry) => entry.private === true).map((entry) => entry.id))
  const references = withoutPrivateReferences(request?.references, privateIds)
  const runRequest: PromptRequest = { ...request }
  if (site !== undefined) runRequest.site = site
  if (references === undefined) delete runRequest.references
  else runRequest.references = references
  return deps.agent()?.prompt(runRequest).then((answer) => {
    if (!answer.queued) {
      deps.setRunTabsOffer(null)
      deps.agentRun.begin(Date.now())
    }
    return answer
  })
})
handleIpc('aster:agent:stop', ['shell'], async () => {
  // Settle, stop, settle again - and every word of that is load-bearing.
  //
  // The first settle is what the person sees: the child takes about two seconds to acknowledge a stop, and a
  // tab that keeps saying "Working" for those two seconds is the complaint this started from. It is safe to
  // settle first because the table refuses a late `task:finish` on a stopped tab (`no-round-running`), so a
  // tool that was mid-flight cannot flip it back.
  //
  // The second settle catches the one tab the first pass could not have known about: a tool call that started
  // in the window between the click and the stop actually landing.
  const before = deps.browserRouter()?.settlePresenceAfterStop() ?? 0
  await deps.agent()?.stop()
  const after = deps.browserRouter()?.settlePresenceAfterStop() ?? 0
  return before + after
})
handleIpc('aster:agent:stopSubagent', ['shell'], (_event, input: { callId: string; index: number }) =>
  deps.agent()?.stopSubagent(input) ?? false
)
/**
 * Switching the runner, and remembering what took.
 *
 * The record is written **after** the switch answers, never on the click, and what it records is the
 * engine and model in the returned state - where the switch landed. That pair becomes both the
 * engine new chats start on and that engine's last-used model, in one write. `rememberEngineSwitch`
 * carries the reasoning; it lives outside this file so the refused-switch case can be tested without
 * an Electron runtime.
 */
handleIpc('aster:agent:switchEngine', ['shell'], async (_event, input: { engineId: string; model: string; effort?: string | null }) => {
  // Captured here: the module-level store is a `let`, and a closure that read it later would not be
  // the one this switch started with.
  const store = deps.settings()
  return rememberEngineSwitch({
    // No agent process yet (a window that opened before the first prompt) is a switch with nothing
    // to do, not an error the click has to report.
    run: () => deps.agent()?.switchEngine(input) ?? Promise.resolve(undefined),
    engine:
      store === null
        ? null
        : {
            current: () => ({
              defaultEngine: store.getDefaultEngine(),
              engineModels: store.getEngineModels()
            }),
            record: (engineId, model) => store.rememberEngine(engineId, model)
          },
    // The composer reads settings from this push. Without it the tag would be right on disk and
    // stale on screen until the next window, on a switch that has just finished.
    publish: () => {
      if (store) deps.broadcast({ type: 'settings', settings: store.publicPath() })
    }
  })
})
handleIpc('aster:agent:sendNow', ['shell'], (_event, id: string) => deps.agent()?.sendNow(id))
handleIpc('aster:agent:queueRemove', ['shell'], (_event, id: string) => deps.agent()?.queueRemove(id))
handleIpc('aster:agent:retry', ['shell'], () => deps.agent()?.retry())
handleIpc('aster:agent:state', ['shell'], () => deps.agent()?.state())
// The explicit re-ask for CLI detection: a person who just installed a command must not wait out a cache.
handleIpc('aster:agent:refreshEngines', ['shell'], () => deps.agent()?.refreshEngines() ?? null)
handleIpc('aster:agent:chats', ['shell'], () => deps.agent()?.chats() ?? [])
handleIpc('aster:agent:chatNew', ['shell'], () => deps.agent()?.chatNew())
handleIpc('aster:agent:chatOpen', ['shell'], (_event, id: string) => deps.agent()?.chatOpen(id))
handleIpc('aster:agent:chatRename', ['shell'], (_event, id: string, name: string) => deps.agent()?.chatRename(id, name))
handleIpc('aster:agent:chatDelete', ['shell'], async (_event, id: string) => {
  // The folder belongs to the conversation: one delete, one cleanup. Kept synchronous before the
  // agent's answer so a renderer that reloads immediately cannot re-read a half-deleted draft.
  clearDraftMedia(join(deps.userDataDir(), DRAFT_MEDIA_ROOT), id)
  const next = await deps.agent()?.chatDelete(id)
  // A chat can die while the process is running. Reusing the startup reconciliation here is the
  // only extra call needed; without it the deleted conversation's tabs stay unreadable until restart.
  try {
    await deps.reconcileRestoredTabOwners()
  } catch (error) {
    console.warn(`[tabs] owner reconciliation after chat delete skipped: ${error instanceof Error ? error.message : String(error)}`)
  }
  return next
})
// A branch copies the conversation up to one reply into a new chat; the source keeps its own file.
handleIpc('aster:agent:chatBranch', ['shell'], (_event, messageId: string, chatId?: string) =>
  deps.agent()?.chatBranch(messageId, chatId)
)
}
