/**
 * The window's shape across launches: size, place, maximized, full screen.
 *
 * Electron restores nothing by itself, and "remember only the normal size" is the failure this exists
 * to avoid: someone who left a window maximized reopened it at the size it had before, which reads as
 * the app forgetting what was on screen. The flags are therefore first-class, not something inferred
 * from the size - a maximized window's bounds are the screen's, and restoring those as a normal window
 * would leave a window that looks maximized but is not (and loses its title-bar controls).
 *
 * The file is user-writable, so this is a parser rather than a cast: a string, a negative size or a
 * missing flag falls back to the default window rather than producing an invisible one.
 */

export interface WindowState {
  readonly width: number
  readonly height: number
  /** Absent when the window was maximized or full screen the last time it was written. */
  readonly x?: number
  readonly y?: number
  readonly maximized: boolean
  readonly fullscreen: boolean
}

/** The first launch's window: the same shape `createWindow` used before this file existed. */
export const DEFAULT_WINDOW_STATE: WindowState = {
  width: 1440,
  height: 920,
  maximized: false,
  fullscreen: false
}

/** Below this a window is a sliver; the app's own minimum is larger, but a corrupt file can say anything. */
const MIN_WIDTH = 480
const MIN_HEIGHT = 320
/** Above this the value is not a window; a display this large does not exist today. */
const MAX_SIDE = 16_384

const usableSide = (value: unknown, fallback: number, minimum: number): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback
  return Math.max(minimum, Math.min(Math.round(value), MAX_SIDE))
}

const usableOrigin = (value: unknown): number | undefined =>
  typeof value === 'number' && Number.isFinite(value) && Math.abs(value) <= MAX_SIDE ? Math.round(value) : undefined

/** Reads whatever the file held. Unknown fields are ignored; a non-object is the default. */
export const parseWindowState = (raw: unknown): WindowState => {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { ...DEFAULT_WINDOW_STATE }
  const record = raw as Record<string, unknown>
  const x = usableOrigin(record.x)
  const y = usableOrigin(record.y)
  return {
    width: usableSide(record.width, DEFAULT_WINDOW_STATE.width, MIN_WIDTH),
    height: usableSide(record.height, DEFAULT_WINDOW_STATE.height, MIN_HEIGHT),
    ...(x === undefined || y === undefined ? {} : { x, y }),
    maximized: record.maximized === true,
    fullscreen: record.fullscreen === true
  }
}

/** What goes to disk. Explicit fields so a future transient value cannot leak into the file. */
export const serializeWindowState = (state: WindowState): WindowState => ({
  width: state.width,
  height: state.height,
  ...(state.x === undefined || state.y === undefined ? {} : { x: state.x, y: state.y }),
  maximized: state.maximized,
  fullscreen: state.fullscreen
})

/**
 * Bounds for every restoreable window.
 *
 * A file from before multiple windows is the single object above; it must keep opening the window it
 * always opened. A list is read window by window, and an entry that is not an object falls back to the
 * default rather than dropping every later window.
 */
export const parseWindowStates = (raw: unknown): WindowState[] => {
  if (raw !== null && typeof raw === 'object' && !Array.isArray(raw)) {
    const record = raw as Record<string, unknown>
    if (Array.isArray(record.windows)) {
      const states = record.windows.map((entry) => parseWindowState(entry))
      return states.length > 0 ? states : [{ ...DEFAULT_WINDOW_STATE }]
    }
  }
  return [parseWindowState(raw)]
}

export const serializeWindowStates = (states: readonly WindowState[]): {
  windows: WindowState[]
} => ({
  windows: states.map(serializeWindowState)
})
