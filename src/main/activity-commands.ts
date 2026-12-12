/**
 * The activity page's write path, in one place.
 *
 * The page used to be a nested function of `bootstrap` for one reason: its clear and undo links touch the
 * activity store, the runtime and the one undo slot, all of which were module-level `let`s of the
 * composition root. That is the shape #102 named - a wide dependency door is usually a missing module, not
 * a page that needs more inputs.
 *
 * So the writes live here and the page only asks for an outcome. The outcome is a word, not a sentence:
 * the wording belongs to the page, which is the only place that knows the language.
 */
import { MAX_ENTRIES, type ActivityEntry } from './activity-log'
import { normalizeSiteInput } from './activity-filter'
import type { ActivityRuntime } from './activity-runtime'
import type { ActivityStore } from './activity-store'
import { clearedActivity } from './cleared-snapshots'
import type { SettingsStore } from './settings-store'

export interface ActivityCommandDeps {
  /** Read per call: bootstrap fills the store in after the protocol handler exists. */
  activity: () => ActivityStore | null
  /** Same reason, and null until the runtime is started. */
  runtime: () => ActivityRuntime | null
  settings: () => SettingsStore | null
  /** The shell's one broadcast channel, for the toast that carries the undo. */
  broadcast: (event: unknown) => void
  /** Opens the settings dialog in the shell: `aster:action 'settings:open'`. */
  openSettings: () => void
}

/**
 * What a link did, in the words the page can translate.
 *
 * Each value is the page's whole input contract - the page turns it into a sentence, so the meaning is
 * written here and not guessed from the name:
 *
 *   cleared        the list was emptied and an undo snapshot was kept; `count` is how many rows can come back
 *   retried        the failed blocks were handed back to the observer; nothing is reported until it runs
 *   flushed        the recorder was told to write now; the page says the summary has started
 *   settingsOpened the shell was asked to open Settings; the page shows no notice
 *   excluded        `site` is the normalised host that was excluded from the past and the future; an empty
 *                  `site` means the url carried nothing usable and NOTHING was written
 */
export type ActivityOutcome =
  | { kind: 'cleared'; count: number }
  | { kind: 'retried' }
  | { kind: 'flushed' }
  | { kind: 'settingsOpened' }
  | { kind: 'excluded'; site: string }

export interface ActivityCommands {
  /** Snapshot, then empty. The snapshot is what the toast's undo puts back. */
  clear(): ActivityOutcome
  retry(): ActivityOutcome
  flush(): ActivityOutcome
  openSettings(): ActivityOutcome
  /** Exclude a site from the past too: a row kept after the request would still be a record of it. */
  exclude(rawSite: string): ActivityOutcome
}

export function createActivityCommands(deps: ActivityCommandDeps): ActivityCommands {
  return {
    clear() {
      const rows: readonly ActivityEntry[] = deps.activity()?.list(MAX_ENTRIES) ?? []
      clearedActivity.keep(rows)
      deps.activity()?.clear()
      deps.runtime()?.clear()
      deps.broadcast({
        type: 'ux',
        notice: { kind: 'activity-cleared', count: clearedActivity.current.length }
      })
      return { kind: 'cleared', count: clearedActivity.current.length }
    },
    retry() {
      deps.runtime()?.retryFailed()
      return { kind: 'retried' }
    },
    flush() {
      deps.runtime()?.flush()
      return { kind: 'flushed' }
    },
    openSettings() {
      deps.openSettings()
      return { kind: 'settingsOpened' }
    },
    exclude(rawSite: string) {
      const site = normalizeSiteInput(rawSite)
      if (site === '') return { kind: 'excluded', site: '' }
      deps.settings()?.addActivityExcludedSite(site)
      deps.activity()?.forgetSite(site)
      deps.runtime()?.forgetSite(site)
      return { kind: 'excluded', site }
    }
  }
}
