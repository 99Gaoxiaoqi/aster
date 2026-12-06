/**
 * The agent's pointer, as arithmetic on the input it sends.
 *
 * The point comes from the same CDP command that moves the real input (`Input.dispatchMouseEvent`),
 * so the picture follows the action rather than an intention announced somewhere else. Nothing is sent
 * to the page to ask where the agent is: a page script could see that, and the page is the one place
 * the agent's position should not be readable.
 */
export interface CursorPoint {
  x: number
  y: number
}

export interface SampledCursor extends CursorPoint {
  press: boolean
}

/** The arrow's size, and the glide's bounds. A press waits at most this long before the click goes. */
export const AGENT_CURSOR = {
  size: 22,
  glideMinMs: 180,
  glideMaxMs: 520,
  /** How long a press may hold the input back while the cursor arrives. */
  pressHoldMs: 140,
  /** The user's pointer this close to the tip takes it away until the agent moves again. */
  dismissDistance: 30
} as const

/**
 * The point a mouse command acts at, in the page's CSS pixels, and whether it presses.
 *
 * A child target's session has its own coordinate space; those calls carry a session id and are not
 * followed. Keys and text leave the pointer where it is.
 */
export function pointOf(method: string, params: unknown): SampledCursor | null {
  if (method !== 'Input.dispatchMouseEvent') return null
  if (typeof params !== 'object' || params === null) return null
  const record = params as Record<string, unknown>
  const type = record['type']
  if (type !== 'mousePressed' && type !== 'mouseMoved' && type !== 'mouseWheel') return null
  const x = record['x']
  const y = record['y']
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return null
  return { x, y, press: type === 'mousePressed' }
}

/** Quicker the shorter the distance: a hop across a page should not look like a drag. */
export function glideMs(distance: number): number {
  if (!Number.isFinite(distance) || distance <= 0) return 0
  return Math.round(Math.min(AGENT_CURSOR.glideMaxMs, AGENT_CURSOR.glideMinMs + distance * 0.55))
}

/** Ease in and out: the cursor leaves and arrives at rest, so the eye can follow where it landed. */
export function easeInOut(t: number): number {
  const p = Math.max(0, Math.min(1, t))
  return p < 0.5 ? 4 * p * p * p : 1 - Math.pow(-2 * p + 2, 3) / 2
}

/**
 * The point along a glide at progress `t`, with a slight arc: two points in a straight line read as a
 * cursor being teleported, while a small bow reads as a hand moving. The bow collapses on long moves,
 * where the destination matters more than the gesture.
 */
export function glideAt(from: CursorPoint, to: CursorPoint, t: number): CursorPoint {
  const p = easeInOut(t)
  const dx = to.x - from.x
  const dy = to.y - from.y
  const distance = Math.hypot(dx, dy)
  const bow = distance < 1 ? 0 : Math.min(28, distance * 0.08)
  // Perpendicular offset, peaking at the midpoint.
  const nx = distance < 1 ? 0 : -dy / distance
  const ny = distance < 1 ? 0 : dx / distance
  const offset = Math.sin(Math.PI * p) * bow
  return { x: from.x + dx * p + nx * offset, y: from.y + dy * p + ny * offset }
}

/** Whether the user's pointer is on the tiny arrow: the one case where it must get out of the way. */
export function pointerOnCursor(cursor: CursorPoint, pointer: CursorPoint): boolean {
  return Math.hypot(cursor.x - pointer.x, cursor.y - pointer.y) <= AGENT_CURSOR.dismissDistance
}
