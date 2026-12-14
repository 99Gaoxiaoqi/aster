/**
 * One page, one binding.
 *
 * `bindTab` attaches a handful of listeners to a `WebContents`, and two of them are `did-stop-loading`.
 * Nothing in a normal open/close cycle binds twice - a tab gets a fresh `WebContents`, and a `WebContents`
 * belongs to exactly one tab - so a second bind on the same page means some path we have not found reached
 * `createTab` with a view that already exists. A real 42-minute window reported 11 listeners on one page
 * (11 = 2x5 + 1), which is five binds, and no test has reproduced it.
 *
 * So this is a trap, not a fix: the second bind is refused, and the refusal carries the stack of whoever
 * asked for it. The value is the record - the next time it happens, the log names the caller instead of
 * leaving another "11 listeners" for someone to explain.
 *
 * Both warnings live here rather than at the call site for a reason that is not tidiness: `browser-manager.ts`
 * is under a frozen ceiling that only moves down, and the two observations belong together anyway. The first
 * says "this page already had listeners" (which is true even for a first bind, when a dependency added one);
 * the second says "and this bind is a repeat, here is who asked".
 *
 * The stack is captured here rather than by the caller so that the frame that called the guard is the first
 * one in it. `Error.captureStackTrace` is V8-only, hence the guard: a missing stack must not turn a duplicate
 * bind into a crash on top of the duplicate bind.
 */

/** The only part of `WebContents` this needs, so the trap can be tested without an Electron runtime. */
export interface ListenerHost {
  listenerCount(event: string): number
}

export type BindTabGuard = (tabId: number, page: ListenerHost) => boolean

export const createBindTabGuard = (): BindTabGuard => {
  const bound = new WeakSet<object>()

  function guard(tabId: number, page: ListenerHost): boolean {
    const already = page.listenerCount('did-stop-loading')
    if (already > 0) {
      console.warn(`[tabs] tab ${tabId} is being bound onto a page with ${already} did-stop-loading listeners`)
    }
    if (!bound.has(page)) {
      bound.add(page)
      return true
    }
    const error = new Error('this WebContents was already bound')
    // Drop this function's own frame: the interesting line is the caller's, not the trap's.
    Error.captureStackTrace?.(error, guard)
    console.warn(
      `[tabs] tab ${tabId} was bound twice; the second bind is refused. Caller:\n${error.stack ?? '(no stack: this runtime does not capture them)'}`
    )
    return false
  }

  return guard
}
