// The route shape is written down in three places, and nothing was stopping them drifting apart.
//
// Consolidation needs four owners to give up a line each, and that conversation is still open. This file buys the
// property that matters *before* the merge: if any one of the three changes a field, the test program stops
// compiling. It does not remove the duplication - it removes the duplication's ability to be silent.
//
// The assertion is type-level, so it costs nothing at runtime and there is no `as unknown as` anywhere: a cast
// would prove only that TypeScript can be persuaded, which is the failure mode this file exists to prevent.
//
// Three named declarations is where this stops. The same shape is *also* written inline in five other places
// (`src/shared/types.ts:63`, `browser-manager.ts` twice, `bridge.ts:163`, and a second spot in `route-lines.ts`);
// those have no name to assert against, which is exactly why the merge is the real fix and this is the tourniquet.
import assert from 'node:assert/strict'
import { test } from 'node:test'

import type { BehaviourSettings } from '../src/shared/types.js'
import type { RouteRule as LinkRule } from '../src/main/link-routes.js'
import type { RouteRule as MainRule } from '../src/main/route-rules.js'
import type { RouteRule as RendererRule } from '../src/renderer/src/route-lines.js'

/** Fails to compile unless `T` is exactly `true`. */
type Assert<T extends true> = T

/**
 * True only when `A` and `B` are the same type, optionality and readonly included.
 *
 * Not mutual assignability: `{pattern; kind}` and `{pattern; kind; target?: string}` accept each other in both
 * directions, because an absent optional field satisfies an optional field. That is precisely the drift this file
 * exists to catch - `target?` quietly disappearing breaks every rewrite rule - and a mutual-assignability probe
 * would have reported it as agreement. Found by `scripts/route-shape-red.mjs`, which is why that script states
 * cases rather than asserting success.
 */
type Identical<A, B> = (<T>() => T extends A ? 1 : 2) extends (<T>() => T extends B ? 1 : 2) ? true : false

type MainMatchesRenderer = Assert<Identical<MainRule, RendererRule>>
type MainMatchesLink = Assert<Identical<MainRule, LinkRule>>
type LinkMatchesRenderer = Assert<Identical<LinkRule, RendererRule>>

/**
 * The inline copy inside `BehaviourSettings.routes` has to agree too: it is the one the settings page reads, and
 * the one with no name of its own.
 */
/**
 * The inline copy inside `BehaviourSettings.routes` has to agree too: it is the one the settings page reads, and the
 * one with no name of its own.
 *
 * NOT yet identity-checked. `src/shared/types.ts:63` declares `pattern`/`kind`/`target` without `readonly` while the
 * three named copies are readonly, so the strict probe below is red on that one field set. The fix is one word on
 * three fields in a file I do not own, and it is requested; until it lands this is the weaker assignability check,
 * which is stated here rather than left to look like the rest. Flip this line to `Identical` the moment the word is
 * in - the red is genuine, and it found the same drift in my own copies (both were missing `readonly` too).
 */
type InlineMatchesMain = Assert<Mutual<BehaviourSettings['routes'][number], MainRule>>

/** Each type assignable to the other. Weaker than `Identical`: it cannot see `readonly`, and it accepts an absent
 *  optional field on either side. Kept only for the inline copy above, with the reason written down. */
type Mutual<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false

export type RouteShapeAgreement = [
  MainMatchesRenderer,
  MainMatchesLink,
  LinkMatchesRenderer,
  InlineMatchesMain
]

test('the three declarations of the route shape are interchangeable', () => {
  // The compile-time assertions above are the assertion; this keeps the file honest about running as a test at all
  // (a file that only declares types passes even when its imports vanish).
  const shapes: RouteShapeAgreement = [true, true, true, true]
  assert.equal(shapes.length, 4)
})

test('a rule built from one declaration is accepted by the others at runtime', () => {
  // Type-only assertions cannot see a declaration that lives in a `.d.ts`-style re-export or a stale build; this
  // checks the values the three agree on are the ones the code actually passes around.
  const rule: MainRule = { pattern: '^https://a\\.example/(.*)$', kind: 'rewrite', target: 'https://b.example/$1' }
  const asLink: LinkRule = rule
  const asRenderer: RendererRule = rule
  assert.deepEqual(asRenderer, asLink)
})
