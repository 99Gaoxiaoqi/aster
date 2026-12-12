/**
 * Send one event to every window.
 *
 * Kept as a factory over the window registry and `sendTo` so the root owns neither a second list nor a
 * second notion of what a window is. The generic is the caller's window value; this module only knows
 * that every entry has one.
 */
export interface BroadcastDeps<T> {
  windows: { all: () => readonly { value: T }[] }
  sendTo: (context: T, event: unknown) => void
}

export function initBroadcast<T>(deps: BroadcastDeps<T>): (event: unknown) => void {
  return (event) => {
    for (const entry of deps.windows.all()) deps.sendTo(entry.value, event)
  }
}
