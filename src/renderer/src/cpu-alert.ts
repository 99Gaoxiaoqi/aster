/**
 * The CPU notice: one quiet line about a page that will not settle, and nothing else.
 *
 * The rules are about not crying wolf:
 *
 *   One line per episode. Main already decides when an episode starts (sustained load) and when it ends (sustained
 *   calm); this component only mirrors that, so a page that stays hot does not redraw a notice every sample.
 *
 *   A closed tab takes its notice with it. The alarm names an id; if that tab is gone, the notice refers to nothing
 *   the person can act on, so it is dropped on the next tab update rather than left as a stale remark.
 *
 *   No number without a subject. "CPU 100%" alone is a fact about the machine; "示例站点 (42s)" is a fact about a tab
 *   the person can close. Anything without a title is shown by its url host, not by its id.
 *
 * The payload arrives as a shell event that the shared `AsterEvent` union does not describe yet (main sends it; the
 * union lives in another lane's file). It is narrowed at the boundary below, which is the only place that assumes
 * anything about its shape.
 */

export interface CpuAlert {
  readonly id: string
  /** The tab's title at the moment the alarm was raised, or its host when it had none. */
  readonly label: string
  /** Seconds of sustained load, as main reported it when the alarm started. */
  readonly seconds: number
}

interface CpuEventPayload {
  readonly app?: unknown
  readonly alarming?: unknown
  readonly recovered?: unknown
}

/** Narrow a shell event to a CPU alarm payload, or undefined for every other event. */
export const cpuPayloadOf = (event: unknown): { alarming: string[]; recovered: string[] } | undefined => {
  if (typeof event !== 'object' || event === null) return undefined
  const payload = event as { type?: unknown; event?: unknown }
  if (payload.type !== 'event') return undefined
  if (typeof payload.event !== 'object' || payload.event === null) return undefined
  const body = payload.event as CpuEventPayload
  if (body.app !== 'cpu') return undefined
  const ids = (value: unknown): string[] =>
    Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
  return { alarming: ids(body.alarming), recovered: ids(body.recovered) }
}

/**
 * Fold one payload into the list on screen.
 *
 * `recovered` removes; `alarming` adds if it is not already there. Empty payloads are no-ops rather than "clear
 * everything", because main sends both lists on every evaluation and clearing on an empty one would flicker.
 */
export const applyCpuPayload = (
  current: readonly CpuAlert[],
  payload: { alarming: readonly string[]; recovered: readonly string[] },
  labelFor: (id: string) => string | undefined
): CpuAlert[] => {
  const recovered = new Set(payload.recovered)
  const kept = current.filter((alert) => !recovered.has(alert.id))
  const present = new Set(kept.map((alert) => alert.id))
  const added: CpuAlert[] = []
  for (const id of payload.alarming) {
    if (present.has(id)) continue
    const label = labelFor(id)
    // A tab that is already gone cannot be pointed at; skipping it is not a silent drop - main will send nothing
    // further for it either, because its process is gone with it.
    if (label === undefined) continue
    present.add(id)
    added.push({ id, label, seconds: 0 })
  }
  return [...kept, ...added]
}

/** Drop alerts for tabs that no longer exist, keeping the order of the ones that do. */
export const pruneCpuAlerts = (current: readonly CpuAlert[], exists: (id: string) => boolean): CpuAlert[] => {
  const kept = current.filter((alert) => exists(alert.id))
  return kept.length === current.length ? (current as CpuAlert[]) : kept
}

/** The single sentence the bar shows. Empty when there is nothing to say. */
export const cpuBannerText = (alerts: readonly CpuAlert[]): string => {
  if (alerts.length === 0) return ''
  const first = alerts[0]
  const rest = alerts.length - 1
  const head = first === undefined ? '' : first.label
  return rest > 0 ? `${head}（另有 ${rest} 个标签）` : head
}
