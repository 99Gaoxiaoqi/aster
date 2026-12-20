/**
 * The main-process half of `observe`, `act` and `expect`: run the page script, own every clock, and say
 * what actually happened.
 *
 * Three rules shape this file, and each one is a failure we have already paid for once:
 *
 *   - **The page never waits.** Every page script is one call that returns a value. The settle window, the
 *     expect poll and the timeouts live here, so a page that hangs costs one call that can be abandoned
 *     instead of a promise nobody can cancel. `stop` keeps working because nothing here waits forever.
 *   - **"I did not see" is not "nothing happened".** A judgment without a network source carries
 *     `available: false` and the reason up to the model; it never becomes an empty request list.
 *   - **A timing judgment is bounded by a deadline, not by hope.** `observe` 10 s, `act` 15 s, `expect`
 *     5 s default / 30 s ceiling, per the design's A3. A timeout returns `unknown`, not a hang.
 *
 * The element table and the name rules are in `observe-script.ts`; which references are still alive is
 * `refs.ts`. This module only decides order, timing and shape.
 */

import type { WebContents } from 'electron'
import {
  clickCommands,
  hitVerdict,
  insertTextCommand,
  isQuietWindow,
  keyCommands,
  sameBox,
  settleLimit,
  withCdpSession,
  type BoxLike,
  type CdpFailure,
  type HitReport
} from './cdp-input'
import { judgeEffect, type NetworkEntryLike, type NetworkSource, type EffectVerdict } from './effect'
import {
  INTERACTION_WORLD,
  actScript,
  armClickProbeScript,
  expectScript,
  measureScript,
  observeScript,
  readClickProbeScript,
  readbackScript,
  riskScript,
  type ActCommand
} from './observe-script'
import { RefBook, refProblemMessage, type RefProblem } from './refs'

/** Ceilings from the design's A3. Named here so the tool layer cannot quietly pick a different one. */
export const OBSERVE_TIMEOUT_MS = 10_000
/** Only the dispatch half of `act`; the settle window below has its own ceiling. See ACT_TOTAL_CEILING_MS. */
export const ACT_TIMEOUT_MS = 15_000
export const EXPECT_DEFAULT_TIMEOUT_MS = 5_000
export const EXPECT_MAX_TIMEOUT_MS = 30_000

/** Default page sizes. `aria` is the broad view; `dom` trades breadth for detail. */
export const ARIA_DEFAULT_LIMIT = 80
export const DOM_DEFAULT_LIMIT = 40

/**
 * How large the `nodes` array may get, measured on its own.
 *
 * It is deliberately not "the size of the answer": a real page at limit 200 measured 27.5 KB of nodes and
 * 15.8 KB of lines, so counting only nodes leaves roughly twice that as the real payload. That is fine here
 * because this constant answers one question - keep the JSON closing and the refs present after trimming -
 * and not the whole-round question, which is #80's. Do not read it as a total.
 */
export const OBSERVE_CHAR_BUDGET = 12_000

/** Trim from the end until the answer fits, and say so - a cut JSON loses the refs that make it usable. */
export const withinListBudget = (nodes: readonly ObserveNode[]): ObserveNode[] => {
  if (nodes.length === 0) return []
  if (JSON.stringify(nodes).length <= OBSERVE_CHAR_BUDGET) return [...nodes]
  const kept: ObserveNode[] = []
  let size = 0
  for (const node of nodes) {
    const next = JSON.stringify(node).length + 1
    if (size + next > OBSERVE_CHAR_BUDGET && kept.length > 0) break
    size += next
    kept.push(node)
  }
  return kept
}

/** A probe reads attributes only; if it takes longer than this, the renderer is blocked. */
export const PROBE_TIMEOUT_MS = 3_000

/**
 * How long the page must stay quiet before a window counts as settled, and the window's own ceiling.
 *
 * 100 ms and 1000 ms follow Kaze's `settle()` (QUIET_MS / DEFAULT_SETTLE_MS): a quiet page answers sooner,
 * and a document that is still loading gets the longer 3000 ms ceiling (see `settleLimit`).
 */
export const QUIET_SPAN_MS = 100
export const SETTLE_CEILING_MS = 3_000

/** Stable-box wait: two readings of the same box 40 ms apart, or 700 ms spent (Kaze's resolve loop). */
export const STABLE_BOX_INTERVAL_MS = 40
export const STABLE_BOX_MAX_MS = 700

/**
 * What `act` can really take: dispatch (15 s) plus the settle window (3 s).
 *
 * The two budgets are deliberately separate - dispatch is a page script, the window is an observation -
 * so the total is their sum, not the larger of them. The tool layer quotes this number; nobody should
 * describe `act` as a 15 s tool.
 */
export const ACT_TOTAL_CEILING_MS = ACT_TIMEOUT_MS + SETTLE_CEILING_MS

export interface ObserveNode {
  readonly ref: string
  readonly name: string
  readonly role: string
  readonly tag: string
  readonly state: readonly string[]
  readonly disabled: boolean
  readonly value?: string
  readonly id?: string
  readonly type?: string
  readonly className?: string
}

export interface ObserveAnswer {
  readonly tabId: number
  readonly url: string
  readonly title: string
  readonly generation: number
  readonly lines: readonly string[]
  readonly nodes: readonly ObserveNode[]
  /** Pagination only: false means there is a `next`, never "the page exceeded what I looked at". */
  readonly complete: boolean
  readonly next: number | null
  readonly total: number
  /** 过滤前的可见控件数。`total` 是过滤后的；两者一起才说明"收窄掉了多少"。 */
  readonly scanned?: number
  readonly warnings: readonly string[]
  readonly timedOut?: true
}

export interface RiskAnswer {
  readonly ok: boolean
  /** `timeout` is its own word: the element might be a submit, and we could not see it in time. */
  readonly problem?: 'malformed' | 'generation' | 'removed' | 'renamed' | 'timeout'
  readonly name?: string
  readonly needsApproval?: boolean
  readonly inForm?: boolean
  /** `form-submit`, `download-link` or `file-input` - the reason the approval gate fires. */
  readonly reason?: string
}

export interface ActAnswer {
  readonly tabId: number
  readonly ref: string
  readonly action: string
  readonly delivery: 'applied' | 'dispatched' | 'received'
  /** Which channel carried the action: `'cdp'` is real Chromium input; `'dom'` is still page JS. */
  readonly method?: 'cdp' | 'dom'
  readonly effect: EffectVerdict['effect']
  readonly settled?: false
  readonly pendingRequests: number
  readonly requestsAfter: EffectVerdict['requestsAfter']
  readonly controlState?: 'verified' | 'unverified'
  readonly actual?: string
  readonly navigated?: { url: string; title: string }
  readonly timedOut?: true
  readonly detail?: string
}

export interface ExpectAnswer {
  readonly tabId: number
  readonly ref: string
  readonly met: boolean
  readonly actual?: string
  readonly timedOut?: boolean
  readonly stale?: boolean
  readonly removed?: boolean
}

/** What the page script answered. Loose on purpose: it crossed a world boundary as JSON. */
type PageAnswer = Record<string, unknown>

// Three helpers in this repo time work out, and only this one returns a result instead of throwing:
// the throwing pair live in src/agent/with-timeout.ts and src/main/tab-organizer.ts. The result-style
// helper used to share their name, which made catch and if (timedOut) each look right at the wrong
// call site.
export const settleWithin = async <T>(work: Promise<T>, ms: number): Promise<{ value?: T; timedOut: boolean }> => {
  let timer: ReturnType<typeof setTimeout> | undefined
  const deadline = new Promise<{ timedOut: true }>((resolve) => {
    timer = setTimeout(() => resolve({ timedOut: true }), ms)
  })
  const answer = await Promise.race([work.then((value) => ({ value, timedOut: false as const })), deadline])
  if (timer !== undefined) clearTimeout(timer)
  return answer
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

/** Run one page script in our own world. The only place this module touches the page. */
const run = async (contents: WebContents, code: string): Promise<PageAnswer> => {
  const answer = await contents.executeJavaScriptInIsolatedWorld(INTERACTION_WORLD, [{ code }])
  return (answer ?? {}) as PageAnswer
}

/**
 * Whether this exact value is part of what the user sent on this turn.
 *
 * Literal on purpose: `includes`, case-sensitive, no trim and no normalisation. A near miss is not a
 * match, because "I recognised something close" is not the promise C16 makes. An empty value is never
 * supplied - `''` is a substring of every message, so it would authorise every password field.
 *
 * The value is read from the action itself, never from a caller-declared flag: a tool argument that says
 * "this came from the user" is exactly the forgery this path has to refuse.
 *
 * One looseness is accepted and named here so nobody re-derives it as a bug: a value with a leading space
 * matches when the message happens to have a space in the same place (`includes(' Hunter2')` holds inside
 * "is Hunter2"). Tightening that means normalising, and normalising is the worse direction - it makes two
 * different values match, which is the mistake C16 exists to prevent. Loose on whitespace, exact on text.
 */
const passwordSupplied = (command: Omit<ActCommand, 'generation'>, userMessage: string | undefined): boolean => {
  if (command.action !== 'fill' && command.action !== 'type') return false
  const value = command.value
  if (typeof value !== 'string' || value === '') return false
  if (typeof userMessage !== 'string') return false
  return userMessage.includes(value)
}

const readable = (node: ObserveNode): string => {
  const extras = [...node.state]
  if (node.value !== undefined && node.value !== '') extras.push(`value="${node.value}"`)
  if (node.className !== undefined && node.className !== '') extras.push(`class="${node.className}"`)
  const suffix = extras.length > 0 ? ` (${extras.join(' ')})` : ''
  return `[${node.ref}] ${node.role} "${node.name}"${suffix}`
}

/** The one shape a timed-out `act` returns: no conclusion, and the next step instead of a guess. */
const timedOutAnswer = (tabId: number, command: Omit<ActCommand, 'generation'>): ActAnswer => ({
  tabId,
  ref: command.ref,
  action: command.action,
  delivery: 'dispatched',
  effect: 'unknown',
  pendingRequests: 0,
  requestsAfter: { available: false, reason: '工具超时，没拿到页面回执' },
  timedOut: true,
  detail: '这次没结论，换个法子（重新观察/缩小范围/问人）'
})

/** A box that crossed the world boundary as JSON, kept only when all four numbers are real. */
const boxOf = (value: unknown): BoxLike | null => {
  if (typeof value !== 'object' || value === null) return null
  const record = value as Record<string, unknown>
  const left = record['left']
  const top = record['top']
  const width = record['width']
  const height = record['height']
  if (typeof left !== 'number' || typeof top !== 'number' || typeof width !== 'number' || typeof height !== 'number') return null
  return { left, top, width, height }
}

const hitOf = (value: unknown): HitReport => {
  if (typeof value !== 'object' || value === null) return { kind: 'none', blocker: null }
  const record = value as Record<string, unknown>
  const kind = record['kind']
  const blocker = typeof record['blocker'] === 'string' ? record['blocker'] : null
  if (kind === 'target' || kind === 'other' || kind === 'none') return { kind, blocker }
  return { kind: 'none', blocker: null }
}

const pointOfAnswer = (answer: PageAnswer): { x: number; y: number } | null => {
  const x = answer.x
  const y = answer.y
  if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return null
  return { x, y }
}

/** A debugger failure is a refusal of the action, never a reason to fall back to script events. */
const cdpFailureAnswer = (outcome: CdpFailure): PageAnswer => ({
  ok: false,
  problem: 'debugger-unavailable',
  stage: outcome.stage,
  detail: outcome.detail
})

/**
 * One tab's interaction state.
 *
 * The generation book is per tab because a reference means nothing outside the page that handed it out;
 * keeping it here rather than in `status` makes "which page is this ref from" impossible to get wrong.
 */
export class Interaction {
  private readonly books = new Map<number, RefBook>()

  private book(tabId: number): RefBook {
    const existing = this.books.get(tabId)
    if (existing !== undefined) return existing
    const created = new RefBook()
    this.books.set(tabId, created)
    return created
  }

  /** Forget a tab: its references die with the page that handed them out. */
  forget(tabId: number): void {
    this.books.delete(tabId)
  }

  async observe(
    tabId: number,
    contents: WebContents,
    options: { format?: 'aria' | 'dom'; start?: number; limit?: number; within?: string; role?: string; text?: string } = {}
  ): Promise<ObserveAnswer> {
    const book = this.book(tabId)
    const generation = book.begin()
    const format = options.format === 'dom' ? 'dom' : 'aria'
    const start = Math.max(0, Math.trunc(options.start ?? 0))
    // `dom` is for looking closely, not for looking at everything: one LCSC page at limit 200 serialised
    // to 43 KB, which the round's budget cut to 801 characters - a JSON that no longer closed and carried
    // no refs. A default must not be able to exceed the budget by itself, so dom defaults to 40 (~9 KB).
    // Callers who want more pass a limit; callers who want breadth use aria.
    const ceiling = format === 'dom' ? 200 : 80
    const fallback = format === 'dom' ? DOM_DEFAULT_LIMIT : ARIA_DEFAULT_LIMIT
    const limit = Math.min(ceiling, Math.max(1, Math.trunc(options.limit ?? fallback)))
    // 空串与纯空白当成"没给"：否则 `text: ''` 会变成"匹配任何名字"，看起来像收窄、实际一条都没筛掉。
    const narrow = (value: string | undefined): string | undefined => {
      if (value === undefined) return undefined
      const trimmed = value.trim()
      return trimmed === '' ? undefined : trimmed
    }
    const within = narrow(options.within)
    const role = narrow(options.role)
    const text = narrow(options.text)
    const answered = await settleWithin(
      // `exactOptionalPropertyTypes` makes `within: undefined` different from "within absent", and absent is what
      // the page script keys on. Spreading only the narrowed values keeps the two apart.
      run(
        contents,
        observeScript({
          generation,
          format,
          limit,
          start,
          ...(within !== undefined ? { within } : {}),
          ...(role !== undefined ? { role } : {}),
          ...(text !== undefined ? { text } : {})
        })
      ),
      OBSERVE_TIMEOUT_MS
    )
    if (answered.timedOut || answered.value === undefined) {
      return {
        tabId,
        url: contents.getURL(),
        title: contents.getTitle(),
        generation,
        lines: [],
        nodes: [],
        complete: false,
        next: null,
        total: 0,
        warnings: [],
        timedOut: true
      }
    }
    const value = answered.value
    const nodes = Array.isArray(value.nodes) ? (value.nodes as ObserveNode[]) : []
    for (const node of nodes) book.remember(generation, node.ref, node.name)
    const warnings = Array.isArray(value.warnings) ? (value.warnings as string[]) : []
    const total = typeof value.total === 'number' ? value.total : nodes.length
    // The budget cuts whichever result is largest, and it does not care that a cut JSON loses its refs.
    // Measuring here - the only place that knows how big this answer will be - lets the answer arrive
    // whole and say how to ask for less, instead of arriving broken and saying nothing useful.
    const kept = withinListBudget(nodes)
    const cut = kept.length < nodes.length
    // Front-loaded because the budget cuts from the end and `warnings` serialises last. The honest version of
    // what that buys, and what it does not:
    //   withinListBudget guarantees  nodes <= OBSERVE_CHAR_BUDGET (shrunk before serialisation: no
    //                                half-written JSON, and every ref in the answer is usable)
    //   it does not guarantee         that the whole answer survives context-budget, which cuts by character
    //                                and depends on how much of the round is left - not visible from here
    //   what removes the failure      #80: truncate at the source, by structure, with `next` - not by
    //                                characters at the consumer
    const notice = cut
      ? `⚠ 结果有 ${total} 个控件，超出单次预算：这里只给了前 ${kept.length} 个的 ref。` +
        `请减小 limit 或改用 format:'aria'（更短、默认 80 条）。`
      : null
    if (notice !== null) warnings.push(notice)
    return {
      tabId,
      url: typeof value.url === 'string' ? value.url : contents.getURL(),
      title: typeof value.title === 'string' ? value.title : contents.getTitle(),
      generation,
      lines: notice === null ? kept.map(readable) : [notice, ...kept.map(readable)],
      nodes: kept,
      complete: kept.length === nodes.length && value.next === null,
      // 过滤前的可见控件数：`total` 是过滤后的，两者一起才说明"收窄掉了多少"。
      ...(typeof value.scanned === 'number' ? { scanned: value.scanned } : {}),
      next: kept.length < nodes.length ? start + kept.length : typeof value.next === 'number' ? value.next : null,
      total,
      warnings
    }
  }

  /**
   * One action, then the settle window.
   *
   * The order matters: dispatch, then watch. A window that starts before the click would include the
   * page's previous activity and call it this action's effect.
   *
   * Two budgets, not one: dispatch may take ACT_TIMEOUT_MS and the window SETTLE_CEILING_MS more, so the
   * worst case here is ACT_TOTAL_CEILING_MS. Keeping them apart is what lets a settled:false answer say
   * whether the page was slow or never went quiet.
   */
  /**
   * What this reference is, before anything is dispatched.
   *
   * A probe has its own short clock: it only reads attributes, so a slow answer means the renderer is
   * blocked (usually by a dialog). Taking 15 s to find that out would make the caller wait for a click
   * it was never going to be allowed to make, so the probe gives up sooner and the refusal says why.
   */
  async probe(
    tabId: number,
    contents: WebContents,
    query: { ref: string; action: 'click' | 'press' }
  ): Promise<RiskAnswer> {
    const book = this.book(tabId)
    const answered = await settleWithin(
      run(contents, riskScript({ generation: book.current(), ref: query.ref, action: query.action })),
      PROBE_TIMEOUT_MS
    )
    if (answered.timedOut || answered.value === undefined) {
      return { ok: false, problem: 'timeout' }
    }
    const value = answered.value
    if (value.ok !== true) {
      const problem = (typeof value.problem === 'string' ? value.problem : 'removed') as NonNullable<RiskAnswer['problem']>
      return { ok: false, problem }
    }
    return {
      ok: true,
      name: typeof value.name === 'string' ? value.name : '',
      needsApproval: value.needsApproval === true,
      inForm: value.inForm === true,
      ...(typeof value.reason === 'string' ? { reason: value.reason } : {})
    }
  }

  async act(
    tabId: number,
    contents: WebContents,
    command: Omit<ActCommand, 'generation'>,
    network: (tabId: number) => NetworkSource,
    options: {
      settleMs?: number
      /** Runtime-owned provenance. It is not a tool argument and is not persisted by this layer. */
      userMessage?: string
    } = {}
  ): Promise<ActAnswer> {
    const started = Date.now()
    const before = { url: contents.getURL(), scroll: 0 }
    const source = network(tabId)
    const since = source.cursor
    const settled = await settleWithin(
      this.dispatch(
        contents,
        { ...command, generation: this.book(tabId).current() },
        // Computed here, per call: no caching, and no `userMessage` means no password fill.
        passwordSupplied(command, options.userMessage)
      ),
      ACT_TIMEOUT_MS
    )
    if (settled.timedOut || settled.value === undefined) {
      return timedOutAnswer(tabId, command)
    }
    const answer = settled.value
    if (answer.timedOut === true) return timedOutAnswer(tabId, command)
    if (answer.ok !== true) {
      const problem = typeof answer.problem === 'string' ? answer.problem : 'removed'
      // Three refusals come from the page rather than from the reference book, and each says something
      // the caller has to do differently. Folding them into `refProblemMessage` would tell a model whose
      // password field was refused that "the control's name changed", which sends it to observe again.
      if (problem === 'password') {
        throw new Error('这是一个密码框：只有你在这一轮消息里给过这个值，我才会填。把原话放进消息里再说一次，或自己输入。')
      }
      if (problem === 'no-option') {
        const options = typeof answer.actual === 'string' ? `可选：${answer.actual}` : '没有读到可选值'
        throw new Error(`下拉框里没有 ${JSON.stringify(command.value ?? '')} 这个选项。${options}`)
      }
      if (problem === 'blocked') {
        const blocker = typeof answer.blocker === 'string' ? answer.blocker : '另一个元素'
        throw new Error(`点不到 ${command.ref}：${blocker} 挡在这个位置上（点击点没落在目标上）。把遮挡的浮层/弹窗关掉，或重新 observe 换个控件。`)
      }
      if (problem === 'not-visible') {
        throw new Error(`${command.ref} 现在不可见（或没有可点击的尺寸），没法操作；重新 observe 看看它还在不在。`)
      }
      if (problem === 'not-enabled') {
        throw new Error(`${command.ref} 被禁用了，操作不会生效。`)
      }
      if (problem === 'not-editable') {
        throw new Error(`${command.ref} 不能输入（不是输入框/可编辑区域，或只读）。`)
      }
      if (problem === 'not-a-select') throw new Error('select 动作只能用在 <select> 上；别的控件用 click/fill。')
      if (problem === 'not-delivered') {
        throw new Error('点击没有送达页面：pointerdown / mousedown 都没有触发（不会退回 DOM 合成点击）。重新 observe 后再试。')
      }
      if (problem === 'debugger-unavailable') {
        const detail = typeof answer.detail === 'string' ? answer.detail : '未知原因'
        const stage = answer.stage === 'attach' ? '连接调试接口失败' : '发送输入命令失败'
        throw new Error(`真输入通道不可用（${stage}：${detail}）。这次没有派发任何动作，也没有退回 DOM 合成的点击/按键。`)
      }
      if (problem === 'unknown-action') throw new Error('这个动作不在 click/fill/type/press/scroll/select 里。')
      throw new Error(refProblemMessage(problem as RefProblem, command.ref))
    }
    // The settle window: watch DOM and network until the page is quiet for QUIET_SPAN_MS, or the
    // ceiling. Both are counted here, because a page that never goes quiet must answer settled:false
    // rather than being waited on forever.
    const ceiling = Math.min(SETTLE_CEILING_MS, Math.max(200, options.settleMs ?? 1_000))
    const watch = await this.watch(contents, ceiling, source, since)
    const verdict = judgeEffect({
      navigated: contents.getURL() !== before.url,
      domMutations: watch.mutations,
      scrollChanged: watch.scrolled,
      quiet: watch.quiet,
      network: source,
      since
    })
    return {
      tabId,
      ref: command.ref,
      action: command.action,
      delivery: typeof answer.delivery === 'string' ? (answer.delivery as ActAnswer['delivery']) : 'dispatched',
      ...(answer.method === 'cdp' || answer.method === 'dom' ? { method: answer.method } : {}),
      effect: verdict.effect,
      ...(verdict.settled === false ? { settled: false as const } : {}),
      pendingRequests: verdict.pendingRequests,
      requestsAfter: verdict.requestsAfter,
      ...(typeof answer.controlState === 'string'
        ? { controlState: answer.controlState as 'verified' | 'unverified' }
        : {}),
      ...(typeof answer.actual === 'string' ? { actual: answer.actual } : {}),
      ...(contents.getURL() !== before.url
        ? { navigated: { url: contents.getURL(), title: contents.getTitle() } }
        : {}),
      // Boundary top-up, not the mechanism: the race above is what enforces the dispatch ceiling. This
      // only covers the case where it lands exactly on the boundary and the race settles first.
      ...(Date.now() - started > ACT_TIMEOUT_MS ? { timedOut: true as const } : {})
    }
  }

  private async dispatch(contents: WebContents, command: ActCommand, allowPassword: boolean): Promise<PageAnswer> {
    const pageCall = async (code: string): Promise<PageAnswer> => {
      const answered = await settleWithin(run(contents, code), ACT_TIMEOUT_MS)
      if (answered.timedOut || answered.value === undefined) return { timedOut: true }
      return answered.value
    }
    const prepared = await pageCall(actScript(command, allowPassword))
    if (prepared.timedOut === true || prepared.ok !== true || prepared.phase !== 'resolved') return prepared

    // Stable box: re-read after STABLE_BOX_INTERVAL_MS until two readings agree, or the budget is spent.
    // A page that moved the control after the first reading must not get a click at the old point.
    let latest: PageAnswer = prepared
    const stabilisedAt = Date.now()
    while (Date.now() - stabilisedAt < STABLE_BOX_MAX_MS) {
      await sleep(STABLE_BOX_INTERVAL_MS)
      const again = await pageCall(measureScript({ generation: command.generation, ref: command.ref }))
      if (again.timedOut === true || again.ok !== true) return again
      const previous = boxOf(latest.box)
      const current = boxOf(again.box)
      latest = { ...prepared, x: again.x, y: again.y, box: again.box, viewport: again.viewport, hit: again.hit }
      if (previous !== null && current !== null && sameBox(previous, current)) break
    }
    const verdict = hitVerdict(hitOf(latest.hit))
    if (!verdict.ok) return { ok: false, problem: 'blocked', blocker: verdict.blocker }
    const point = pointOfAnswer(latest)
    if (point === null) return { ok: false, problem: 'not-visible' }

    if (command.action === 'press') {
      const outcome = await withCdpSession(contents, async (send) => {
        for (const entry of keyCommands(command.key ?? 'Enter')) await send(entry)
      })
      if (!outcome.ok) return cdpFailureAnswer(outcome)
      return { ok: true, delivery: 'dispatched', method: 'cdp' }
    }

    if (command.action === 'click') {
      const urlBefore = contents.getURL()
      const outcome = await withCdpSession(contents, async (send) => {
        // A capture-phase probe listens for pointerdown/mousedown: element.click() fires neither, so a
        // trusted hit that the page swallows still counts as delivered, and a missed point shows as one.
        const armed = await pageCall(armClickProbeScript())
        if (armed.timedOut === true) return { landed: false, timedOut: true }
        if (armed.ok !== true) return { landed: false, timedOut: false }
        for (const entry of clickCommands(point)) await send(entry)
        const read = await pageCall(readClickProbeScript())
        return { landed: read.hit === true, timedOut: read.timedOut === true }
      })
      if (!outcome.ok) {
        // A send failure leaves the probe armed; disarm it so a listener we added is not left on the page.
        await pageCall(readClickProbeScript())
        return cdpFailureAnswer(outcome)
      }
      if (outcome.value.timedOut) return { timedOut: true }
      let landed = outcome.value.landed
      if (!landed) {
        // Navigation destroys the isolated world before the probe can be read; the URL is the signal then.
        const navigated = contents.getURL() !== urlBefore
        const loading = typeof contents.isLoading === 'function' && contents.isLoading()
        if (navigated || loading) landed = true
      }
      if (!landed) return { ok: false, problem: 'not-delivered' }
      return { ok: true, delivery: 'dispatched', method: 'cdp' }
    }

    if (command.action === 'fill' || command.action === 'type') {
      const text = command.value ?? ''
      const outcome = await withCdpSession(contents, async (send) => {
        if (command.action === 'fill' && text === '') {
          // Fill with an empty string clears the selection `actScript` made: Backspace is how a person does it.
          for (const entry of keyCommands('Backspace')) await send(entry)
        } else {
          await send(insertTextCommand(text))
        }
      })
      if (!outcome.ok) return cdpFailureAnswer(outcome)
      const readback = await pageCall(readbackScript({ generation: command.generation, ref: command.ref }))
      if (readback.timedOut === true) return readback
      const controlState = readback.controlState === 'verified' ? 'verified' : 'unverified'
      // A password's readback carries `controlState` and no `actual` (the page withholds it, C27-c); what
      // is not in the answer cannot leak from here, so there is no second copy of that rule to drift.
      return {
        ok: true,
        delivery: 'applied',
        method: 'cdp',
        controlState,
        ...(typeof readback.actual !== 'string' ? {} : { actual: readback.actual })
      }
    }

    return { ok: false, problem: 'unknown-action' }
  }

  /**
   * Count what moved during the window, and whether it went quiet before the ceiling.
   *
   * A mutation counter, not a full observation: the question is "did anything change", and re-enumerating
   * the page on every mutation would be the expensive way to answer it.
   *
   * Every page call here is bounded by what is left of the window. That is the second half of A3, and it
   * was missing: the loop had a ceiling for *stopping* and none for *waiting*, so a wedged renderer hung
   * the settle window exactly as it would have hung the dispatch.
   */
  private async watch(
    contents: WebContents,
    ceilingMs: number,
    source: NetworkSource,
    since: number
  ): Promise<{ mutations: number; scrolled: boolean; quiet: boolean }> {
    const started = Date.now()
    let limit = ceilingMs
    /** What is left of the window. Never 0: a zero-ms race would report a timeout we did not spend. */
    const remaining = (): number => Math.max(1, started + limit - Date.now())
    let mutations = 0
    let scrolled = false
    let lastChange = started
    const observerInstalled = await settleWithin(
      run(contents, `
      (() => {
        const key = '__asterMutationCounter';
        if (globalThis[key]) globalThis[key].stop();
        const counter = { count: 0 };
        const watcher = new MutationObserver((records) => { counter.count += records.length });
        watcher.observe(document.documentElement, { subtree: true, childList: true, attributes: true, characterData: true });
        const scrollStart = window.scrollY;
        globalThis[key] = {
          stop: () => watcher.disconnect(),
          read: () => ({ count: counter.count, scrolled: window.scrollY !== scrollStart })
        };
        return { ok: true };
      })()
    `),
      remaining()
    )
    // No counter means no reading: report nothing rather than a zero that reads as "nothing moved".
    if (observerInstalled.timedOut) return { mutations: 0, scrolled: false, quiet: false }
    void observerInstalled.value
    let quiet = false
    while (Date.now() - started < limit) {
      await sleep(100)
      const answered = await settleWithin(
        run(contents, `
        (() => {
          const state = globalThis.__asterMutationCounter;
          return state ? Object.assign(state.read(), { ready: document.readyState }) : { count: 0, scrolled: false, ready: document.readyState };
        })()
      `),
        remaining()
      )
      // A read that did not come back ends the window with what we already have. Moving on to the next
      // poll would spend the rest of the ceiling asking the same wedged page.
      if (answered.timedOut || answered.value === undefined) break
      const reading = answered.value
      const count = typeof reading.count === 'number' ? reading.count : 0
      if (count !== mutations) {
        mutations = count
        lastChange = Date.now()
      }
      if (reading.scrolled === true) scrolled = true
      const ready = typeof reading.ready === 'string' ? reading.ready : 'complete'
      // A document that is still loading gets the longer ceiling: its own scripts have not run yet.
      limit = settleLimit(limit, ready, SETTLE_CEILING_MS)
      const networkIdle = source.available ? source.entriesAfter(since).every((entry) => entry.status !== undefined) : true
      if (
        isQuietWindow({
          networkIdle,
          readyState: ready,
          silentForMs: Date.now() - lastChange,
          quietSpanMs: QUIET_SPAN_MS
        })
      ) {
        quiet = true
        break
      }
    }
    // Bounded on its own: the window is over, and a wedged page must not extend the act call past its ceiling.
    await settleWithin(
      run(contents, `(() => { const state = globalThis.__asterMutationCounter; if (state) state.stop(); return { ok: true }; })()`),
      1_000
    )
    return { mutations, scrolled, quiet }
  }

  /** One expectation, polled until it holds or the deadline passes. Never waits inside the page. */
  async expect(
    tabId: number,
    contents: WebContents,
    query: { ref: string; value?: string; checked?: boolean; enabled?: boolean; text?: string; timeoutMs?: number },
    book?: RefBook
  ): Promise<ExpectAnswer> {
    const refs = book ?? this.book(tabId)
    const timeoutMs = Math.min(
      EXPECT_MAX_TIMEOUT_MS,
      Math.max(0, Math.trunc(query.timeoutMs ?? EXPECT_DEFAULT_TIMEOUT_MS))
    )
    const generation = refs.current()
    const deadline = Date.now() + timeoutMs
    let last: PageAnswer = {}
    do {
      // Each poll gets what is left of the deadline, so a wedged page cannot hold expect past it. Without
      // this the deadline was only checked *between* polls, and one page call with no answer was enough.
      const polled = await settleWithin(
        run(
          contents,
          expectScript({
            generation,
            ref: query.ref,
            ...(query.value === undefined ? {} : { value: query.value }),
            ...(query.checked === undefined ? {} : { checked: query.checked }),
            ...(query.enabled === undefined ? {} : { enabled: query.enabled }),
            ...(query.text === undefined ? {} : { text: query.text })
          })
        ),
        Math.max(1, deadline - Date.now())
      )
      if (polled.timedOut || polled.value === undefined) break
      last = polled.value
      if (last.met === true) {
        return {
          tabId,
          ref: query.ref,
          met: true,
          ...(typeof last.actual === 'string' ? { actual: last.actual } : {})
        }
      }
      if (last.stale === true || last.removed === true) break
      if (Date.now() >= deadline) break
      await sleep(100)
    } while (Date.now() < deadline)
    return {
      tabId,
      ref: query.ref,
      met: false,
      ...(typeof last.actual === 'string' ? { actual: last.actual } : {}),
      ...(last.stale === true ? { stale: true } : {}),
      ...(last.removed === true ? { removed: true } : {}),
      ...(Date.now() >= deadline && last.met !== true ? { timedOut: true } : {})
    }
  }
}

export type { NetworkEntryLike }
