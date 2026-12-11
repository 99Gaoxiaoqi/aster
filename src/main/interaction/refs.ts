/**
 * References to page elements, and what makes one stale.
 *
 * A model names an element by a short opaque string (`r7`) that this module hands out during `observe`.
 * Nothing about it is written into the page's DOM: a page attribute (the first draft used
 * `data-aster-ref`) is readable by the site, would collide with its own attributes, and is a fingerprint
 * the page can key on. The mapping therefore lives in the isolated world, which page scripts cannot see,
 * and the rules about when a reference dies live here so they can be tested without a browser.
 *
 * Four ways a reference dies, and they are deliberately not one error:
 *
 *   - the document navigated            -> "页面已经换了"
 *   - the element left the document     -> "r7 已经不在页面上了"
 *   - the element was replaced in place -> removed above; never silently retargeted
 *   - the reference is from an older observe (generation) -> "这个引用来自上一版，请重新 observe"
 *
 * "Never substitute a similarly named element automatically" is the contract's rule, and it is the one
 * that keeps a mis-click from looking like a success: after any re-render the model has to observe again.
 */

/** A reference is `r` plus an index into the current generation's element table. */
export const REF_PATTERN = /^r(\d{1,6})$/

/** Why an action refuses to run. Each one gets its own sentence; a single "stale" would hide the cause. */
export type RefProblem = 'malformed' | 'generation' | 'removed' | 'renamed'

export interface RefSubject {
  readonly ref: string
  /** The generation the caller last observed. */
  readonly generation: number
  /** The accessible name recorded at observe time. */
  readonly name: string
}

export interface RefCheck {
  readonly ok: boolean
  readonly problem?: RefProblem
}

/**
 * The per-tab book of generations.
 *
 * One generation per `observe` call: every observation starts a fresh table, so a reference from before it
 * cannot address an element the model never saw. Numbers are monotonic rather than per-observe counters,
 * because a counter that restarts lets an old reference collide with a new element - the exact "acts on
 * something else" failure the whole mechanism exists to prevent.
 */
export class RefBook {
  private generation = 0
  private readonly names = new Map<string, string>()

  /** Start a new generation; every reference handed out before it is now stale. */
  begin(): number {
    this.generation += 1
    this.names.clear()
    return this.generation
  }

  current(): number {
    return this.generation
  }

  /** Record the name a reference stood for when it was handed out. */
  remember(generation: number, ref: string, name: string): void {
    if (generation !== this.generation) return
    this.names.set(ref, name)
  }

  /** The name recorded for a reference in the current generation, if any. */
  nameOf(ref: string): string | undefined {
    return this.names.get(ref)
  }

  /**
   * Whether this reference may still be used, given what the page says about the element now.
   *
   * The caller supplies `present` (the element is still in the document) and `name` (the accessible name
   * computed now). A name that changed is a refusal, not a retarget: a control whose label moved from
   * "Search" to "Delete account" is a different control, whatever its position in the tree.
   */
  check(subject: RefSubject, now: { readonly present: boolean; readonly name: string }): RefCheck {
    if (!REF_PATTERN.test(subject.ref)) return { ok: false, problem: 'malformed' }
    if (subject.generation !== this.generation) return { ok: false, problem: 'generation' }
    if (!now.present) return { ok: false, problem: 'removed' }
    const recorded = this.names.get(subject.ref)
    if (recorded !== undefined && now.name !== recorded) return { ok: false, problem: 'renamed' }
    return { ok: true }
  }
}

/** The sentence the model sees. One per problem, because the next step differs for each. */
export const refProblemMessage = (problem: RefProblem, ref: string): string => {
  if (problem === 'malformed') return `${ref} 不是一个元素引用；先用 observe 取一个新的。`
  if (problem === 'generation') return '这个引用来自上一版页面，请重新 observe。'
  if (problem === 'removed') return `${ref} 已经不在页面上了，请重新 observe。`
  return `${ref} 上的控件名字变了（可能已被替换），请重新 observe 后确认再操作。`
}
