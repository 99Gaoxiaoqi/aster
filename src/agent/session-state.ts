import type { StoredWireMessage } from './chat-store'

/**
 * The agent session state that used to be a row of `let` bindings at the top of `agent/index.ts`.
 *
 * `index.ts` is the utility-process entry point: 2,977 lines, no exports, its whole interface being
 * `port.post` / `port.on`. After the tools were moved out (#106 knives 1 to 3) what remained was a
 * core of thirty module-level `let`s shared by most of the top-level functions, which is why nothing
 * else could be moved: a function that touches eighteen of them cannot travel without them.
 *
 * ## Why a writable object, not getters
 *
 * Measured before designing: `wireHistory` is replaced whole seven times (`wireHistory = chat.wireHistory`)
 * and mutated in place six more (`wireHistory.push(...)`). A read-only getter would fail all thirteen.
 * Whoever moves the next family will measure the same thing and reach the same answer, unless that
 * family turns out to be write-once - check before assuming this shape is the right one for it.
 *
 * ## Why the import face is pinned to one
 *
 * A writable object that anyone can import is a writable object that anyone can write. `index.ts` is
 * currently the only importer, and a test asserts that count, because "one more module imported it" is
 * exactly the change that would not show up in any behavioural test.
 *
 * ## What is not here yet
 *
 * One field. The other twenty-nine stay in `index.ts` until their own slice, because moving them
 * together is the 683-reference change this session already decided against: slices are cut by concept,
 * each small enough to read, each revertible on its own.
 */
export const session = {
  wireHistory: [] as StoredWireMessage[]
}
