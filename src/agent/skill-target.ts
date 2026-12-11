/**
 * @kind module
 *
 * Turning a recorded target back into a live reference.
 *
 * A skill records *what the person touched* (`tag`, `id`, `name`, `role`, `label`); `act` works on a `ref`
 * that `observe` issued for one render of the page. Between the two sits this: an ordered match whose
 * failure mode is "stop", never "pick something similar".
 *
 * The order and the multi-match rule are product decisions, taken from the card:
 *
 *   1 id          the recorded id, exactly, and unique on the page
 *   2 name        the recorded name attribute, exactly, and unique
 *   3 role+name   same role and same accessible name, unique
 *   4 tag+text    same tag and same visible text, unique
 *   5 anything else is no match: the step stops and says the control is not there any more
 *
 * More than one match is a stop as well, with one exception: if exactly one of them was hit by rule 1, that one
 * wins, because an exact id is not a similarity. There is deliberately no "take the first" fallback - clicking
 * the wrong control is worse than stopping, which is the whole reason this file exists.
 */

export interface MatchTarget {
  readonly tag: string
  readonly id?: string
  readonly name?: string
  readonly role?: string
  readonly label?: string
}

/** The part of an observed node this file reads. `name` is the accessible name; `text` is not needed. */
export interface MatchNode {
  readonly ref: string
  readonly tag: string
  readonly name?: string
  readonly role?: string
  readonly id?: string
}

export type MatchResult =
  | { readonly ok: true; readonly ref: string; readonly basis: 'id' | 'name' | 'role+name' | 'tag+name' }
  | { readonly ok: false; readonly reason: string }

const same = (left: string | undefined, right: string | undefined): boolean => {
  if (left === undefined || right === undefined) return false
  return left.trim() !== '' && left.trim() === right.trim()
}

/**
 * The controls rule 1 names, in the order the page listed them.
 *
 * Kept separate because the multi-match rule needs to know whether one of the candidates is an exact id hit.
 */
const byId = (target: MatchTarget, nodes: readonly MatchNode[]): MatchNode[] =>
  target.id === undefined ? [] : nodes.filter((node) => same(node.id, target.id))

export const matchRef = (target: MatchTarget, nodes: readonly MatchNode[]): MatchResult => {
  const exact = byId(target, nodes)

  if (target.id !== undefined) {
    if (exact.length === 1) return { ok: true, ref: (exact[0] as MatchNode).ref, basis: 'id' }
    if (exact.length > 1) {
      return { ok: false, reason: `${exact.length} controls share the recorded id "${target.id}", so none of them is the one that was recorded` }
    }
  }

  const candidates: Array<{ basis: 'name' | 'role+name' | 'tag+name'; found: MatchNode[] }> = [
    { basis: 'name', found: target.name === undefined ? [] : nodes.filter((node) => same(node.name, target.name)) },
    {
      basis: 'role+name',
      found:
        target.role === undefined || target.label === undefined
          ? []
          : nodes.filter((node) => same(node.role, target.role) && same(node.name, target.label))
    },
    {
      basis: 'tag+name',
      found:
        target.label === undefined
          ? []
          : nodes.filter((node) => same(node.tag, target.tag) && same(node.name, target.label))
    }
  ]

  for (const { basis, found } of candidates) {
    if (found.length === 1) return { ok: true, ref: (found[0] as MatchNode).ref, basis }
    if (found.length > 1) {
      // The one exception: an exact id among the candidates wins outright.
      const withId = exact.length === 1 ? found.filter((node) => (node.ref === (exact[0] as MatchNode).ref)) : []
      if (withId.length === 1) return { ok: true, ref: (withId[0] as MatchNode).ref, basis: 'id' }
      return {
        ok: false,
        reason: `found ${found.length} similar controls, and none of them is the recorded one (stopping rather than guessing)`
      }
    }
  }

  return { ok: false, reason: 'the recorded control is not on this page any more' }
}
