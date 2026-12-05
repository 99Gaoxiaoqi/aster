/**
 * The set of windows the app owns, by kind.
 *
 * A registry rather than filters at each call site: "the agent does not see private windows" is true
 * because `regular()` never yields one, not because seven callers remembered to check. The registry
 * keeps no Electron types so the membership rules are testable without a window; `index.ts` stores
 * the window and its `BrowserManager` as the entry's value.
 *
 * Recency is the focus order: `mostRecent()` answers where a routed link goes, and a closed window is
 * removed so it can never answer again. `regular()` preserves insertion order; `mostRecentRegular()`
 * follows focus, because "the window you were using" is a fact about attention, not creation.
 */

import type { WindowKind } from '../shared/window-model'

export interface ManagedWindow<T> {
  /** `BrowserWindow.id`. Stable for the window's lifetime and unique in the process. */
  readonly id: number
  readonly kind: WindowKind
  readonly value: T
}

export class WindowRegistry<T> {
  private readonly entries = new Map<number, ManagedWindow<T>>()
  /** Window ids in focus order; the last one was focused most recently. */
  private readonly recency: number[] = []

  add(id: number, kind: WindowKind, value: T): ManagedWindow<T> {
    const entry: ManagedWindow<T> = { id, kind, value }
    this.entries.set(id, entry)
    this.touch(id)
    return entry
  }

  /** Forget a window. Returns the entry so its owner can close the right browser and session. */
  remove(id: number): ManagedWindow<T> | undefined {
    const entry = this.entries.get(id)
    if (entry === undefined) return undefined
    this.entries.delete(id)
    const at = this.recency.indexOf(id)
    if (at !== -1) this.recency.splice(at, 1)
    return entry
  }

  get(id: number): ManagedWindow<T> | undefined {
    return this.entries.get(id)
  }

  has(id: number): boolean {
    return this.entries.has(id)
  }

  all(): ManagedWindow<T>[] {
    return [...this.entries.values()]
  }

  ofKind(kind: WindowKind): ManagedWindow<T>[] {
    return this.all().filter((entry) => entry.kind === kind)
  }

  /** The windows extensions, agent tools, history and the session file may enumerate. */
  regular(): ManagedWindow<T>[] {
    return this.ofKind('regular')
  }

  /** Record that this window has the keyboard. Unknown ids are ignored. */
  touch(id: number): void {
    if (!this.entries.has(id)) return
    const at = this.recency.indexOf(id)
    if (at !== -1) this.recency.splice(at, 1)
    this.recency.push(id)
  }

  /** The most recently focused window of `kind`, or null. */
  mostRecent(kind?: WindowKind): ManagedWindow<T> | null {
    for (let index = this.recency.length - 1; index >= 0; index -= 1) {
      const id = this.recency[index]
      if (id === undefined) continue
      const entry = this.entries.get(id)
      if (entry !== undefined && (kind === undefined || entry.kind === kind)) return entry
    }
    return null
  }

  /** Where a link from another app and a Little Window's "open in Aster" go. */
  mostRecentRegular(): ManagedWindow<T> | null {
    return this.mostRecent('regular')
  }
}
