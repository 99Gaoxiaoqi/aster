/**
 * The two questions a write has to answer before it is dispatched.
 *
 * They are separate on purpose. `check` asks "did this exact action just happen?", which is about
 * the person double-clicking a button and has nothing to do with permission. `verify` asks "was this
 * action approved, for this tab, just now?", which is the confirmation card's token. Merging them
 * would lose the distinction: a repeat is refused even when both tokens were legitimately issued, and
 * an approved action on another tab is still refused even though nothing repeated.
 *
 * The order the caller must use is check, verify, dispatch, commit; it is not cosmetic: verifying first would
 * consume the single-use token on a double-click, so the second attempt reports "this approval was
 * already used" instead of "you just did that". The person clicked twice; telling them their approval
 * was spent is both wrong and unfixable by clicking again.
 *
 * Both answers are fail-closed. The refusal reasons are deliberately distinct: a model that is told
 * "expired" retries, one that is told "already used" does not, so collapsing them into one sentence
 * would remove the only signal it has for deciding what to do next.
 */
import { createHash, randomUUID } from 'node:crypto'

/** What the confirmation card hands back. Carried as JSON across the tool boundary, so no class. */
export interface ApprovalToken {
  readonly token: string
  readonly tabId: number
  /** The action kinds this token covers. One card, one kind, but a list keeps room for "apply to all". */
  readonly kinds: readonly string[]
  /** Hash of the summary the person actually read. The text itself never travels in the token. */
  readonly summaryHash: string
  readonly expiresAt: number
}

/** What the operation says about itself when it presents a token. */
export interface ApprovalRequest {
  readonly tabId: number
  readonly kind: string
  readonly summary: string
}

/** What the operation says about itself when it asks whether it is a repeat. */
export interface ThrottleRequest {
  readonly tabId: number
  readonly ref?: string
  readonly action: string
  readonly value?: string
}

/**
 * The refusal the model sees. `action` and `summary` are echoed back because the model has to be able
 * to say what it was trying to do; without them the message is "blocked" and nothing else.
 */
export interface ApprovalBlocked {
  readonly reason: string
  readonly action: string
  readonly summary: string
}

export type ApprovalDecision = { readonly allowed: true } | { readonly allowed: false; readonly blocked: ApprovalBlocked }

export const APPROVAL_TTL_MS = 120_000
export const THROTTLE_MS = 5_000

/** Hash of the summary the person read. Kept out of the token so the token stays small and greppable. */
export const summaryHash = (summary: string): string =>
  createHash('sha256').update(summary, 'utf8').digest('hex').slice(0, 32)

const blocked = (reason: string, action: string, summary: string): ApprovalDecision => ({
  allowed: false,
  blocked: { reason, action, summary }
})

export interface ApprovalOptions {
  /** Injected so a test can step time without sleeping. */
  readonly now?: () => number
  readonly ttlMs?: number
  readonly throttleMs?: number
  /** Injected only so tests can make the token literal readable; production uses randomUUID. */
  readonly mint?: () => string
}

/**
 * The registry of outstanding approvals, plus the repeat window.
 *
 * One instance per process, held by whoever dispatches writes. Nothing here reaches the disk: an
 * approval that does not survive a restart is the correct behaviour, because the card the person saw
 * is gone by then.
 */
export class Approvals {
  private readonly issued = new Map<string, ApprovalToken>()
  private readonly used = new Set<string>()
  private readonly lastByKey = new Map<string, number>()
  private readonly now: () => number
  private readonly ttlMs: number
  private readonly throttleMs: number
  private readonly mint: () => string

  constructor(options: ApprovalOptions = {}) {
    this.now = options.now ?? (() => Date.now())
    this.ttlMs = options.ttlMs ?? APPROVAL_TTL_MS
    this.throttleMs = options.throttleMs ?? THROTTLE_MS
    this.mint = options.mint ?? (() => randomUUID())
  }

  /**
   * Record an approval. Called once, after the person said yes to the card - never before, and never
   * on the "remembered" path where there was no card to approve.
   */
  issue(request: { tabId: number; kind: string; summary: string }): ApprovalToken {
    const token: ApprovalToken = {
      token: this.mint(),
      tabId: request.tabId,
      kinds: [request.kind],
      summaryHash: summaryHash(request.summary),
      expiresAt: this.now() + this.ttlMs
    }
    this.sweep()
    this.issued.set(token.token, token)
    return token
  }

  /**
   * Single use, bound to one tab, one action kind and the summary the person read.
   *
   * The presented object is only a claim; the registry is the truth. A structurally perfect token
   * that was never issued is refused exactly like a missing one.
   */
  verify(token: unknown, request: ApprovalRequest): ApprovalDecision {
    const presented = readToken(token)
    if (presented === null) return blocked('缺少确认令牌：这个动作需要先向用户确认。', request.kind, request.summary)
    const stored = this.issued.get(presented.token)
    if (stored === undefined) {
      return blocked('确认令牌无效：没有为这个动作签发过令牌。', request.kind, request.summary)
    }
    if (this.used.has(stored.token)) {
      return blocked('确认令牌已经用过：一次确认只能执行一次动作。', request.kind, request.summary)
    }
    if (this.now() >= stored.expiresAt) {
      this.issued.delete(stored.token)
      return blocked('确认令牌已过期：请重新向用户确认。', request.kind, request.summary)
    }
    if (stored.tabId !== request.tabId) {
      return blocked('确认令牌属于另一个标签：确认时的标签和要操作的标签不是同一个。', request.kind, request.summary)
    }
    if (!stored.kinds.includes(request.kind)) {
      return blocked(`确认令牌只覆盖 ${stored.kinds.join('、')}：不能拿它执行 ${request.kind}。`, request.kind, request.summary)
    }
    if (stored.summaryHash !== summaryHash(request.summary)) {
      return blocked('动作内容与用户确认的不一致：请重新确认。', request.kind, request.summary)
    }
    // Kept in the registry rather than deleted: a second use has to be told it was already used,
    // which is a different sentence from unknown token and points at a different fix.
    this.used.add(stored.token)
    return { allowed: true }
  }

  /**
   * Drop expired approvals and stale repeat keys.
   *
   * Without this both maps grow for the life of the process: an agent that asks for many cards and
   * never satisfies them would leave one entry per card. Cheap enough to run on every issue.
   */
  private sweep(): void {
    const at = this.now()
    for (const [token, record] of this.issued) {
      if (at >= record.expiresAt) this.issued.delete(token)
    }
    for (const [key, last] of this.lastByKey) {
      if (at - last >= this.throttleMs) this.lastByKey.delete(key)
    }
  }
  /**
   * Record that the action was actually dispatched.
   *
   * Separate from check because the window has to count what happened, not what was asked for. A
   * write that was refused for a missing approval never happened; recording it would make the person's
   * retry - after they approved the card - look like a double click for five seconds.
   *
   * Order the caller must use: check, verify, dispatch, commit. Committing before verify is the
   * failure this split exists to prevent.
   */
  commit(request: ThrottleRequest): void {
    const key = [request.tabId, request.ref ?? '', request.action, request.value ?? ''].join('\u0000')
    this.lastByKey.set(key, this.now())
    this.sweep()
  }
  /**
   * Refuse a second identical action inside the window, whatever its approval says.
   *
   * The key is what makes two clicks "the same click": the tab, the element, the action and the value.
   * Two different elements in the same tab are different keys, and so are a click and a fill.
   */
  check(request: ThrottleRequest): ApprovalDecision {
    const key = [request.tabId, request.ref ?? '', request.action, request.value ?? ''].join('\u0000')
    const at = this.now()
    const last = this.lastByKey.get(key)
    if (last !== undefined && at - last < this.throttleMs) {
      return blocked('刚刚已经执行过同一个动作：请先看结果，不要重复提交。', request.action, request.value ?? '')
    }
    return { allowed: true }
  }
}

/** Structural read only. Semantic checks happen against the registry, never here. */
const readToken = (value: unknown): ApprovalToken | null => {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  if (typeof record.token !== 'string' || record.token === '') return null
  if (typeof record.tabId !== 'number' || !Number.isInteger(record.tabId)) return null
  if (!Array.isArray(record.kinds) || !record.kinds.every((kind) => typeof kind === 'string')) return null
  if (typeof record.summaryHash !== 'string') return null
  if (typeof record.expiresAt !== 'number' || !Number.isFinite(record.expiresAt)) return null
  return {
    token: record.token,
    tabId: record.tabId,
    kinds: record.kinds as string[],
    summaryHash: record.summaryHash,
    expiresAt: record.expiresAt
  }
}

/**
 * The one registry production uses.
 *
 * A module-level instance rather than a field on `BrowserManager` so the write path can import it from
 * wherever it dispatches, and so the manager's only knowledge of approvals stays the single `issue` call
 * inside `confirmAction`. Tests build their own `Approvals` with an injected clock; this one is never
 * used by them.
 */
export const approvals = new Approvals()
