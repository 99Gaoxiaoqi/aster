/**
 * The repeatable-tasks IPC family and its timer.
 *
 * Five channels: list, save, remove, set (enable/disable), run (manual "Run now"). The store and
 * runner are created lazily on first use because `registerIpc()` runs before `app.whenReady()`, and
 * `app.getPath('userData')` is only valid once ready. The first timer tick is 20 seconds in, like the
 * skill schedule runner, so it always lands after the app is ready.
 *
 * The runner uses the same cadence as the skill schedule runner: check once a minute. `tick()` does
 * nothing when no task is due.
 */
import { join } from 'node:path'

import type { AgentHost } from '../agent-host'
import { handleIpc } from '../ipc-handle'
import { RepeatableTaskRunner, RepeatableTaskStore } from '../repeatable-tasks'

export interface RepeatableTasksIpcDeps {
  /** The running agent, read per call: null until bootstrap has started it. */
  agent: () => AgentHost | null
  /** The user-data directory, read per call: `app.getPath` is only valid after ready. */
  userDataDir: () => string
}

const FIRST_TICK_MS = 20_000
const TICK_MS = 60_000

export function registerRepeatableTasksIpc(deps: RepeatableTasksIpcDeps): void {
  let store: RepeatableTaskStore | null = null
  let runner: RepeatableTaskRunner | null = null

  const ensure = (): { store: RepeatableTaskStore; runner: RepeatableTaskRunner } => {
    if (store === null || runner === null) {
      store = new RepeatableTaskStore(join(deps.userDataDir(), 'repeatable-tasks.json'))
      runner = new RepeatableTaskRunner({
        store,
        run: async (task) => {
          const agent = deps.agent()
          if (agent === null) throw new Error('The agent is not running.')
          const answer = await agent.prompt({ text: task.prompt })
          if (!answer.accepted) throw new Error('The prompt was refused.')
        },
        onRun: (task, error) => {
          if (error !== null) console.warn(`[repeatable] ${task.id}: run failed`, error)
        }
      })
    }
    return { store, runner }
  }

  const tick = (): void => {
    try {
      void ensure()
        .runner.tick()
        .catch((error: unknown) => console.warn('[repeatable] tick failed', error))
    } catch (error) {
      console.warn('[repeatable] tick failed', error)
    }
  }
  setTimeout(tick, FIRST_TICK_MS).unref()
  setInterval(tick, TICK_MS).unref()

  handleIpc('aster:repeatable:list', ['shell'], () => ensure().store.list())
  handleIpc('aster:repeatable:save', ['shell'], (_event, request: unknown) => ensure().store.save(request))
  handleIpc('aster:repeatable:remove', ['shell'], (_event, id: string) => ensure().store.remove(id))
  handleIpc('aster:repeatable:set', ['shell'], (_event, request: { id: string; enabled: boolean }) =>
    ensure().store.setEnabled(request?.id, request?.enabled)
  )
  handleIpc('aster:repeatable:run', ['shell'], async (_event, id: string) => {
    const task = ensure().store.list().find((entry) => entry.id === id)
    if (task === undefined) return null
    const agent = deps.agent()
    if (agent === null) return { accepted: false }
    const answer = await agent.prompt({ text: task.prompt })
    return { accepted: answer.accepted }
  })
}
