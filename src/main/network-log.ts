/**
 * What a page asked for, kept in memory, so the agent can answer "the interface is empty" with evidence.
 *
 * A white screen, a lazy list that never fills, a request that came back 500 while the page drew nothing:
 * none of those are visible in the page text, and a screenshot shows the symptom only. The one place the
 * reason exists is the network, which is why this module exists beside `read_tab` rather than inside it.
 *
 * Two rules shape the design:
 *
 *   1. Collection is on by default. A feature the user has to switch on before an error can be explained
 *      is a feature that is off when the error happens. Only the main document and XHR/fetch requests are
 *      kept - a page's scripts, images and fonts are not evidence and would push the evidence out of a
 *      500-entry ring.
 *   2. A silent empty answer is a lie. Attach can genuinely fail (the tab is gone, the protocol version
 *      is unsupported, the contents is not a page), and the difference between "nothing was collected"
 *      and "nothing was sent" is the whole point of the tool, so every read goes through `ensureAttached`
 *      and a failure is thrown with its reason. Nothing here degrades into an empty list.
 *
 * CDP is a second, independent path from `webRequest` in `index.ts`: Electron allows one listener per
 * webRequest event and that one is already the ad blocker, so the two must not be merged. It is also
 * not affected by DevTools being open - measured on 2026-12-11 in both directions (attach then
 * openDevTools, and openDevTools then attach): neither throws, both keep receiving `Network.*`. That is
 * why there is deliberately no "another debugger is attached, skip collection" branch.
 *
 * Nothing is written to disk. The buffer is per tab, capped, and dies with the tab.
 */

/** How many entries one tab keeps. Old entries are dropped, newest wins: evidence is read now or not at all. */
export const NETWORK_RING_SIZE = 500

/** The types that count as evidence. Everything else (scripts, images, fonts, styles) is not kept. */
const KEPT_TYPES = new Set(['Document', 'XHR', 'Fetch'])

/** The response body ceiling. A model cannot read 2 MB of JSON, and pretending it did is worse than cutting. */
export const NETWORK_BODY_MAX = 32 * 1024

/**
 * How many response bodies one tab keeps, and how much of each.
 *
 * The numbers come from the tool's own rhythm rather than from a memory budget: an agent runs
 * `list_requests`, picks an id, and reads it a second or two later. That is the window in which the
 * renderer still holds the body for a small JSON and (measured 2026-12-11, lcsc's 92 KB `/bff/cache`)
 * no longer holds it for a large one - so the copy has to be taken when the response finishes.
 */
export const PREFETCH_ENTRIES = 8

/**
 * How much of one body is kept.
 *
 * Deliberately the same number as `NETWORK_BODY_MAX`: this cache exists to answer a read that would have
 * been cut at that ceiling anyway, and a copy that is cut differently from the live answer would make the
 * same request describe itself two ways. `totalChars` rides along so the cut is still declared.
 *
 * It counts **UTF-16 code units**, not bytes - it is `String.length`, because that is what `cutBody` cuts.
 * A full ring of 8 copies is therefore ~256 KiB of heap for ASCII and ~512 KiB for CJK, and a bound quoted
 * in bytes would be wrong by that factor on a Chinese page.
 */
export const PREFETCH_BODY_MAX = NETWORK_BODY_MAX

/**
 * Bodies above this size on the wire are not copied at all.
 *
 * They would be cut to `PREFETCH_BODY_MAX` for the model either way, and the copy is taken by decoding the
 * whole payload in this process first - so the ceiling is about the transient cost, not the kept cost.
 *
 * It is checked against `encodedDataLength` **before** `getResponseBody` is sent, so a body this large is
 * never materialised. That is also the limit of the promise: `encodedDataLength` is bytes on the wire, and
 * a highly compressible JSON can decode to far more than its wire size. This keeps obvious giants out; it
 * is not a hard bound on what one decode can cost, and it is not meant to be read as one.
 */
export const PREFETCH_SKIP_ABOVE = 4 * 1024 * 1024

/** How many copies may be in flight per tab. A page that fires fifty XHRs at once must not queue fifty. */
const PREFETCH_IN_FLIGHT_MAX = 6

/**
 * How long one copy may take before it is given up on.
 *
 * The slots above are what stops a burst of responses from turning into a burst of protocol calls, and a
 * slot is only released when its copy settles. A renderer that stops answering would therefore hold slots
 * forever and end that tab's pre-fetching with nothing to show for it - the same shape as `warm` without a
 * ceiling, which is why this is the same kind of number. A copy that times out is a miss, nothing more:
 * `read` then answers exactly as it did before this cache existed.
 */
export const PREFETCH_COPY_TIMEOUT_MS = 3_000

/** Only these are evidence by type; a JSON document body is a page, not a payload. */
const PREFETCH_TYPES = new Set(['XHR', 'Fetch'])

/**
 * How long `warm` waits for `Network.enable` before the page is allowed to load anyway.
 *
 * Measured by a reviewer on 2026-12-11: with a webContents that has never navigated, `Network.enable` can
 * simply not answer until something commits. Waiting on it without a ceiling would turn "capture is not
 * ready" into "open_tab never returns", and page usability outranks evidence.
 */
export const NETWORK_WARM_TIMEOUT_MS = 3_000

/** Header names whose value never leaves this process, only their presence. */
const SECRET_HEADERS = new Set(['authorization', 'cookie', 'set-cookie', 'proxy-authorization'])

export interface NetworkHeader {
  readonly name: string
  /** `[hidden]` for the names in `SECRET_HEADERS`: the fact that a session cookie was sent is evidence too. */
  readonly value: string
}

export interface NetworkEntry {
  /** Monotonic per tab and never reused, so a cursor from an old read cannot match a new request. */
  readonly seq: number
  readonly requestId: string
  readonly method: string
  readonly url: string
  /** null while the request is still in flight, or when it failed. */
  status: number | null
  /** `Document`, `XHR` or `Fetch`; the first one the page asked for at that url. */
  readonly type: string
  mimeType: string
  /** Response bytes as Chromium counted them; 0 until the request finishes. */
  encodedDataLength: number
  /** When the request started, ms since epoch, from CDP's monotonic clock plus the wall clock at attach. */
  readonly ts: number
  /** Why it failed, verbatim from CDP. */
  failed?: string
  readonly request?: { readonly headers: NetworkHeader[]; readonly postData?: string }
  response?: { readonly headers: NetworkHeader[] }
}

export interface NetworkStartResult {
  readonly tabId: number
  readonly attached: boolean
  readonly pattern: string | null
  /** Entries dropped by the reset, so "I cleared it" is a number the caller can see. */
  readonly cleared: number
}

export interface NetworkListQuery {
  readonly filter?: string | undefined
  readonly limit?: number | undefined
  readonly afterSequence?: number | undefined
}

export interface NetworkListResult {
  readonly tabId: number
  /** The debugger is attached to this page. */
  readonly attached: boolean
  /**
   * `false` when collection is attached but not live (`Network.enable` failed or timed out). Entries are
   * empty in that state, and `reason` is the difference between "the page sent nothing" and "I was not
   * watching" - the two must never read the same.
   */
  readonly available: boolean
  readonly reason?: string
  /** When collection became live for this tab. Requests before this are not in the ring, and this says so. */
  readonly collectingSince: string
  /**
   * Present when the page on screen loaded before collection was live: its own first requests may be
   * missing, and a caller that assumed "not in the list" meant "not sent" would be wrong.
   */
  readonly note?: string
  /** The url pattern collection is confined to, when one is set. */
  readonly pattern: string | null
  /** Entries in the ring that matched `filter` (not only the ones on this page). */
  readonly matching: number
  /** The highest sequence in the ring, so a caller can read forward from now without a first page. */
  readonly latest: number
  /** Pass this back as `afterSequence` to read what arrived later. */
  readonly cursor: number
  readonly hasMore: boolean
  readonly entries: readonly NetworkEntryView[]
}

/** What the model sees for one request: a line it can reason about, not the raw CDP event. */
export interface NetworkEntryView {
  readonly seq: number
  readonly requestId: string
  readonly method: string
  readonly status: number | null
  readonly type: string
  readonly mimeType: string
  readonly encodedDataLength: number
  readonly ts: string
  readonly url: string
  /** True when the url was cut for this view; `read_response` has the whole one. */
  readonly urlTruncated: boolean
  readonly failed: string | null
  /** True while the request has no response yet: a page waiting on this is the interesting case. */
  readonly pending: boolean
}

export interface NetworkReadResult {
  readonly tabId: number
  readonly requestId: string
  readonly part: 'request' | 'response'
  readonly url: string
  readonly method: string
  readonly status: number | null
  readonly mimeType: string
  readonly headers: readonly NetworkHeader[]
  readonly body: string
  /** The body was cut at `maxChars`. Never silent: this and `fullLength` are the pair that says so. */
  readonly truncated: boolean
  /** The whole body length in characters, before the cut. */
  readonly fullLength: number
  readonly returnedLength: number
  /** The body arrived base64-encoded (an image, a zip, a font): the text is a lossy decode, not the payload. */
  readonly binary: boolean
  /** Why a body could not be read, verbatim, when CDP refused. */
  readonly note?: string
}

/** The slice of `webContents` this module uses. Narrow on purpose: a fake can be a plain object. */
export interface NetworkTarget {
  isDestroyed(): boolean
  getURL(): string
  once(event: 'destroyed', listener: () => void): unknown
  removeListener(event: 'destroyed', listener: () => void): unknown
  debugger: {
    isAttached(): boolean
    attach(protocolVersion?: string): void
    detach(): void
    sendCommand(method: string, params?: Record<string, unknown>): Promise<unknown>
    on(event: 'message', listener: (event: unknown, method: string, params: unknown) => void): void
    removeListener(event: 'message', listener: (event: unknown, method: string, params: unknown) => void): void
  }
}

/** A body copied when it finished, plus the length the whole thing had before the copy was cut. */
export interface PrefetchedBody {
  /** At most `PREFETCH_BODY_MAX` UTF-16 code units: what a live read of the same response would have returned. */
  readonly text: string
  /** The whole body's length. This is what keeps a cut read from calling 32 KB the payload. */
  readonly totalChars: number
  /** The payload arrived base64-encoded; `text` is a lossy decode of it, exactly as a live read does. */
  readonly binary: boolean
}

interface TabLog {
  target: NetworkTarget
  /** Epoch ms when collection started; the honest left edge of what the ring can contain. */
  since: number
  /** Whether the main document of the page on screen was seen. False means it loaded before collection. */
  documentSeen: boolean
  /** Always the target's own answer, never a flag this class keeps: one source of truth for "attached". */
  entries: NetworkEntry[]
  seq: number
  pattern: string | null
  /** The last attach failure, cleared by a successful attach. Quoted verbatim in the thrown error. */
  failure: string | null
  /** Resolves when `Network.enable` has answered; `warm` awaits it before a page is allowed to load. */
  enablePromise: Promise<void> | null
  /** Bodies copied as they finished, in arrival order, so the oldest can go first. */
  readonly prefetch: Map<string, PrefetchedBody>
  /** Copies still running. Bounded, and awaited by the test seam instead of by a timer. */
  readonly prefetching: Set<Promise<void>>
  readonly onDestroyed: () => void
}

const nowMs = (): number => Date.now()

/** Case-insensitive substring. A pattern is a filter, not a regex language nobody asked for. */
export const matchesPattern = (url: string, pattern: string | null): boolean =>
  pattern === null || pattern === '' || url.toLowerCase().includes(pattern.toLowerCase())

/** Headers as pairs, with the secret values replaced by an honest marker. */
export function redactHeaders(raw: unknown): NetworkHeader[] {
  if (raw === null || typeof raw !== 'object') return []
  const headers: NetworkHeader[] = []
  for (const [name, value] of Object.entries(raw as Record<string, unknown>)) {
    const text = typeof value === 'string' ? value : String(value)
    headers.push({ name, value: SECRET_HEADERS.has(name.toLowerCase()) ? '[hidden]' : text })
  }
  return headers
}

/** The body as text plus the two fields that keep a cut from reading as the whole thing. */
export function cutBody(body: string, maxChars: number): { body: string; truncated: boolean; fullLength: number } {
  const ceiling = Math.max(1, maxChars)
  return {
    body: body.length > ceiling ? body.slice(0, ceiling) : body,
    truncated: body.length > ceiling,
    fullLength: body.length
  }
}

/** Keep the request fields a model can act on; passwords and tokens in a form body are values, so they go. */
export function readablePostData(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || raw === '') return undefined
  return raw.replace(
    /((?:^|&)(?:password|passwd|pwd|token|access_token|refresh_token|api_key|apikey)=)[^&]*/gi,
    '$1[hidden]'
  )
}

export class NetworkLog {
  private readonly tabs = new Map<number, TabLog>()

  constructor(
    private readonly ring = NETWORK_RING_SIZE,
    /** How many copies to keep. 0 is "off", and the test that proves P1 depends on this cache builds one. */
    private readonly prefetchEntries = PREFETCH_ENTRIES,
    /** How long one copy may take. Shorter in a test that means to hang, never shorter in the product. */
    private readonly copyTimeoutMs = PREFETCH_COPY_TIMEOUT_MS
  ) {}

  /**
   * Start collecting for a tab.
   *
   * Called when the tab is created, for regular tabs only. A failure is stored rather than thrown: tab
   * creation must not fail because evidence could not be collected, and the reason has to survive until
   * a tool asks - which is where it is quoted (see `ensureAttached`).
   */
  watch(tabId: number, target: NetworkTarget): void {
    const existing = this.tabs.get(tabId)
    if (existing !== undefined) {
      if (existing.target === target) return
      this.forget(tabId)
    }
    const onDestroyed = (): void => {
      this.tabs.delete(tabId)
    }
    const log: TabLog = {
      target,
      since: nowMs(),
      documentSeen: false,
      entries: [],
      seq: 0,
      pattern: null,
      failure: null,
      enablePromise: null,
      prefetch: new Map<string, PrefetchedBody>(),
      prefetching: new Set<Promise<void>>(),
      onDestroyed
    }
    this.tabs.set(tabId, log)
    target.once('destroyed', onDestroyed)
    this.attach(log)
  }

  /** The tab is gone: drop its buffer and its listener. Nothing to persist by design. */
  forget(tabId: number): void {
    const log = this.tabs.get(tabId)
    if (log === undefined) return
    this.tabs.delete(tabId)
    log.target.removeListener('destroyed', log.onDestroyed)
    if (!log.target.isDestroyed() && log.target.debugger.isAttached()) {
      try {
        log.target.debugger.detach()
      } catch {
        // A detach that fails is a contents that is already gone; there is nothing left to clean up.
      }
    }
  }

  /** Whether evidence is being collected for this tab right now, straight from the target. */
  attached(tabId: number): boolean {
    const log = this.tabs.get(tabId)
    return log !== undefined && !log.target.isDestroyed() && log.target.debugger.isAttached()
  }

  /** Reset the buffer and (re)point the pattern. Also the place a tab that was never watched gets attached. */
  start(tabId: number, target: NetworkTarget, pattern: string | undefined): NetworkStartResult {
    let log = this.tabs.get(tabId)
    if (log === undefined || log.target !== target) {
      this.watch(tabId, target)
      log = this.tabs.get(tabId)
    }
    if (log === undefined) throw new Error('无法附加网络采集：标签已关闭。')
    this.ensureAttached(log)
    const cleared = log.entries.length
    log.entries = []
    // The copies are part of what was collected: keeping them would answer reads with bodies whose
    // entries the caller can no longer see, which reads as "this is still the page" when it is not.
    log.prefetch.clear()
    log.pattern = pattern !== undefined && pattern.trim() !== '' ? pattern.trim() : null
    return { tabId, attached: true, pattern: log.pattern, cleared }
  }

  /**
   * The ring, newest page first-past-a-cursor style: entries are oldest-first, and `afterSequence` asks
   * for what arrived after the last read.
   */
  list(tabId: number, target: NetworkTarget, query: NetworkListQuery): NetworkListResult {
    const log = this.entry(tabId, target)
    this.ensureAttached(log)
    if (log.failure !== null) {
      // Attached but not collecting: say which, with the reason. An empty list here would claim the page
      // sent nothing, which is a different fact and the one that gets believed.
      return {
        tabId,
        attached: log.target.debugger.isAttached(),
        available: false,
        reason: log.failure,
        collectingSince: new Date(log.since).toISOString(),
        pattern: log.pattern,
        matching: 0,
        latest: log.entries.reduce((highest, entry) => Math.max(highest, entry.seq), 0),
        cursor: query.afterSequence ?? 0,
        hasMore: false,
        entries: []
      }
    }
    const filter = query.filter?.trim() ?? ''
    const matching = log.entries.filter((entry) => filter === '' || matchesPattern(entry.url, filter))
    const limit = clamp(query.limit ?? 50, 1, 200)
    const after = query.afterSequence ?? 0
    const fresh = matching.filter((entry) => entry.seq > after)
    const page = fresh.slice(0, limit)
    const latest = log.entries.reduce((highest, entry) => Math.max(highest, entry.seq), 0)
    const note = documentNote(log)
    return {
      tabId,
      attached: true,
      available: true,
      collectingSince: new Date(log.since).toISOString(),
      ...(note === undefined ? {} : { note }),
      pattern: log.pattern,
      matching: matching.length,
      latest,
      cursor: page.length > 0 ? (page.at(-1) as NetworkEntry).seq : after,
      hasMore: fresh.length > page.length,
      entries: page.map((entry) => viewOf(entry))
    }
  }

  /** One request or response: the headers plus the body, with the cut declared. */
  async read(
    tabId: number,
    target: NetworkTarget,
    requestId: string,
    part: 'request' | 'response',
    maxChars: number
  ): Promise<NetworkReadResult> {
    const log = this.entry(tabId, target)
    this.ensureAttached(log)
    const entry = [...log.entries].reverse().find((candidate) => candidate.requestId === requestId)
    if (entry === undefined) {
      // Not "empty": the id is either wrong or its entry was dropped by the ring, and the caller has to
      // know which tool state produced the answer. The list names the ids that do exist.
      throw new Error(
        `找不到 requestId ${requestId}：它不在这个标签的最近 ${this.ring} 条里。先用 list_requests 取一个 id。`
      )
    }
    const base = {
      tabId,
      requestId,
      part,
      url: entry.url,
      method: entry.method,
      status: entry.status,
      mimeType: entry.mimeType
    }
    if (part === 'request') {
      // The body of a request is what the page sent: a form or a JSON payload, redacted like a header.
      const cut = cutBody(readablePostData(entry.request?.postData) ?? '', maxChars)
      return {
        ...base,
        headers: entry.request?.headers ?? [],
        body: cut.body,
        truncated: cut.truncated,
        fullLength: cut.fullLength,
        returnedLength: cut.body.length,
        binary: false
      }
    }
    let text = ''
    let binary = false
    /** The whole body's length when a copy knows it; `null` means "whatever CDP just handed us". */
    let totalChars: number | null = null
    let note: string | undefined
    try {
      const answer = (await log.target.debugger.sendCommand('Network.getResponseBody', {
        requestId
      })) as { body?: unknown; base64Encoded?: unknown }
      const raw = typeof answer.body === 'string' ? answer.body : ''
      binary = answer.base64Encoded === true
      text = binary ? Buffer.from(raw, 'base64').toString('utf8') : raw
      totalChars = text.length
    } catch (error) {
      // The body lives in the renderer's cache: a navigation or a suspend takes it away. Saying so is the
      // difference between "no body to read" and "the body was empty".
      note = `响应体不可读：${errorMessage(error)}`
    }
    if (text === '') {
      // Empty from CDP is either a genuinely empty body or a body the renderer already let go of. The copy
      // taken when the response finished tells the two apart - and it is the same text a live read at t≈0
      // would have returned, so nothing downstream has to know which one it got.
      const cached = log.prefetch.get(requestId)
      if (cached !== undefined && cached.text !== '') {
        text = cached.text
        totalChars = cached.totalChars
        binary = cached.binary
        note = undefined
      }
    }
    const cut = cutBody(text, maxChars)
    const fullLength = totalChars ?? cut.fullLength
    return {
      ...base,
      headers: entry.response?.headers ?? [],
      body: cut.body,
      // A copy is cut at PREFETCH_BODY_MAX, so the cut is invisible to `cutBody` unless the whole length is
      // compared against what is actually being returned. This is the one line that keeps a pre-fetched
      // answer from claiming 32 KB is the payload.
      truncated: cut.truncated || fullLength > cut.body.length,
      fullLength,
      returnedLength: cut.body.length,
      binary,
      ...(note === undefined ? {} : { note })
    }
  }

  /**
   * Attach and wait until `Network.enable` has answered.
   *
   * The reason this exists: a fresh webContents' *first* navigation can issue its parse-time XHRs before
   * Chromium enables the Network domain for that renderer, and no later `Network.enable` replays them.
   * Measured on Electron 45, 2026-12-11: that first load's own fetch was captured in 1 of 3 runs, while
   * navigating to about:blank first and then to the url captured it in 3 of 3. `open_tab` uses that
   * (see BrowserManager.openAgentTab) - do not delete this and the warm-up together without re-measuring.
   */
  async warm(tabId: number, target: NetworkTarget, timeoutMs = NETWORK_WARM_TIMEOUT_MS): Promise<void> {
    const log = this.entry(tabId, target)
    if (!log.target.debugger.isAttached()) {
      this.attach(log)
      if (!log.target.debugger.isAttached()) {
        log.failure = log.failure ?? '附加失败，原因未知。'
        return
      }
    }
    const pending = log.enablePromise ?? Promise.resolve()
    let timer: ReturnType<typeof setTimeout> | undefined
    const timedOut = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMs)
    })
    const answer = await Promise.race([pending.then(() => 'enabled' as const), timedOut])
    if (timer !== undefined) clearTimeout(timer)
    if (answer === 'timeout') {
      // No renderer yet means `Network.enable` can simply never answer. Record it and let the page load:
      // the tool reports `available: false` with this sentence instead of pretending nothing was sent.
      log.failure = `Network.enable 在 ${timeoutMs} ms 内没有应答（页面可能还没有渲染进程）。`
    }
  }

  /** Test seam: the entries as stored, so a test can assert the ring without going through a view. */
  entriesOf(tabId: number, target: NetworkTarget): readonly NetworkEntry[] {
    return this.entry(tabId, target).entries
  }

  /** A CDP event, routed here so the tests can drive the same path the debugger does. */
  handleEvent(tabId: number, method: string, params: unknown): void {
    const log = this.tabs.get(tabId)
    if (log === undefined) return
    const payload = (params ?? {}) as Record<string, unknown>
    if (method === 'Network.requestWillBeSent') {
      this.onRequest(log, payload)
      return
    }
    if (method === 'Network.responseReceived') {
      this.onResponse(log, payload)
      return
    }
    if (method === 'Network.loadingFinished') {
      this.onFinished(log, payload)
      return
    }
    if (method === 'Network.loadingFailed') {
      this.onFailed(log, payload)
    }
  }

  private entry(tabId: number, target: NetworkTarget): TabLog {
    const log = this.tabs.get(tabId)
    if (log !== undefined && log.target === target) return log
    // A tab whose contents was replaced (a restored session, a reloaded view) keeps its id; the buffer of
    // the old one is not the new page's evidence, so it starts again rather than being inherited.
    this.watch(tabId, target)
    const fresh = this.tabs.get(tabId)
    if (fresh === undefined) throw new Error('无法附加网络采集：标签已关闭。')
    return fresh
  }

  private ensureAttached(log: TabLog): void {
    if (log.target.isDestroyed()) {
      log.failure = '标签页已关闭。'
      throw new Error(`无法附加网络采集：${log.failure}`)
    }
    if (log.target.debugger.isAttached()) return
    this.attach(log)
    if (!log.target.debugger.isAttached()) {
      throw new Error(`无法附加网络采集：${log.failure ?? '附加失败，原因未知。'}`)
    }
  }

  private attach(log: TabLog): void {
    const listener = (_event: unknown, method: string, params: unknown): void => {
      const tabId = this.tabIdOf(log)
      if (tabId === null) return
      this.handleEvent(tabId, method, params)
    }
    try {
      log.target.debugger.attach('1.3')
      log.target.debugger.on('message', listener)
      log.enablePromise = log.target.debugger.sendCommand('Network.enable').then(
        () => {
          log.failure = null
        },
        (error: unknown) => {
          log.failure = errorMessage(error)
        }
      )
      log.failure = null
    } catch (error) {
      log.failure = errorMessage(error)
    }
  }

  private tabIdOf(log: TabLog): number | null {
    for (const [id, candidate] of this.tabs) if (candidate === log) return id
    return null
  }

  private onRequest(log: TabLog, payload: Record<string, unknown>): void {
    const request = payload.request as { url?: unknown; method?: unknown; headers?: unknown; postData?: unknown } | undefined
    const url = typeof request?.url === 'string' ? request.url : ''
    const type = typeof payload.type === 'string' ? payload.type : 'Other'
    if (url === '' || !KEPT_TYPES.has(type)) return
    if (!matchesPattern(url, log.pattern)) return
    const requestId = typeof payload.requestId === 'string' ? payload.requestId : ''
    if (requestId === '') return
    const entry: NetworkEntry = {
      seq: ++log.seq,
      requestId,
      method: typeof request?.method === 'string' ? request.method : 'GET',
      url,
      status: null,
      type,
      mimeType: '',
      encodedDataLength: 0,
      // `wallTime` is epoch seconds; `timestamp` is monotonic and cannot be shown to a person as a clock.
      ts: Math.round((typeof payload.wallTime === 'number' ? payload.wallTime : nowMs() / 1000) * 1000),
      request: {
        headers: redactHeaders(request?.headers),
        ...(readablePostData(request?.postData) === undefined
          ? {}
          : { postData: request?.postData as string })
      }
    }
    log.entries.push(entry)
    if (type === 'Document') log.documentSeen = true
    if (log.entries.length > this.ring) log.entries.splice(0, log.entries.length - this.ring)
  }

  private onResponse(log: TabLog, payload: Record<string, unknown>): void {
    const entry = this.find(log, payload.requestId)
    if (entry === undefined) return
    const response = payload.response as { status?: unknown; mimeType?: unknown; headers?: unknown } | undefined
    if (typeof response?.status === 'number') entry.status = response.status
    if (typeof response?.mimeType === 'string') entry.mimeType = response.mimeType
    entry.response = { headers: redactHeaders(response?.headers) }
  }

  private onFinished(log: TabLog, payload: Record<string, unknown>): void {
    const entry = this.find(log, payload.requestId)
    if (entry === undefined) return
    if (typeof payload.encodedDataLength === 'number') entry.encodedDataLength = payload.encodedDataLength
    this.prefetchResponse(log, entry)
  }

  /**
   * Copy a response body at the moment it finishes, because that is the only moment it is reliably there.
   *
   * Measured 2026-12-11 on lcsc's `/bff/cache` (92 KB JSON): readable at t≈0, `No resource with given
   * identifier found` at t≈0.95 s, and still gone at 15 s even with `maxTotalBufferSize` raised - so the
   * buffer arguments are not the lever and the copy has to happen up front. Small bodies survive for
   * minutes either way, which is why this is best effort and not a correctness path.
   *
   * Never throws: it runs inside a CDP event, where a thrown error would take the collector down for a
   * response nobody asked about. Private tabs cannot reach here at all - `browser-manager.ts` never calls
   * `watch` for them, so there is no `TabLog`, no events, and nothing to copy.
   */
  private prefetchResponse(log: TabLog, entry: NetworkEntry): void {
    if (this.prefetchEntries <= 0) return
    if (!PREFETCH_TYPES.has(entry.type)) return
    if (!/json/i.test(entry.mimeType)) return
    if (entry.failed !== undefined) return
    if (entry.encodedDataLength > PREFETCH_SKIP_ABOVE) return
    if (log.prefetching.size >= PREFETCH_IN_FLIGHT_MAX) return
    if (!log.target.debugger.isAttached()) return
    const { requestId } = entry
    const work = this.copyBody(log, requestId).finally(() => {
      log.prefetching.delete(work)
    })
    log.prefetching.add(work)
    void work
  }

  private async copyBody(log: TabLog, requestId: string): Promise<void> {
    try {
      const answer = (await this.answerWithin(log, requestId)) as {
        body?: unknown
        base64Encoded?: unknown
      }
      const raw = typeof answer.body === 'string' ? answer.body : ''
      if (raw === '') return
      const binary = answer.base64Encoded === true
      const text = binary ? Buffer.from(raw, 'base64').toString('utf8') : raw
      if (text === '') return
      this.remember(log, requestId, {
        text: text.length > PREFETCH_BODY_MAX ? text.slice(0, PREFETCH_BODY_MAX) : text,
        totalChars: text.length,
        binary
      })
    } catch {
      // The body was already gone, or the tab died between the event and the command. Either way the cache
      // simply holds nothing for this id, and `read` answers exactly as it did before this existed.
    }
  }

  private remember(log: TabLog, requestId: string, body: PrefetchedBody): void {
    log.prefetch.delete(requestId)
    log.prefetch.set(requestId, body)
    // Oldest out first, never largest: the only bodies worth keeping are the large ones this cache exists
    // for, so evicting by size would drop exactly those and keep the small ones the renderer holds anyway.
    while (log.prefetch.size > this.prefetchEntries) {
      const oldest = log.prefetch.keys().next()
      if (oldest.done === true) break
      log.prefetch.delete(oldest.value)
    }
  }

  /** Test seam: what the copies hold for one tab, in the order they arrived. */
  prefetchedOf(tabId: number, target: NetworkTarget): ReadonlyMap<string, PrefetchedBody> {
    return this.entry(tabId, target).prefetch
  }

  /**
   * One `getResponseBody`, but never for longer than the ceiling.
   *
   * The losing promise is not cancelled - it cannot be - but `Promise.race` has already attached a handler
   * to it, so a renderer that answers (or fails) long after the timeout cannot surface as an unhandled
   * rejection. What the timeout buys is the slot: the copy settles, `finally` releases it, and the next
   * response still gets one.
   */
  private async answerWithin(log: TabLog, requestId: string): Promise<unknown> {
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      return await Promise.race([
        log.target.debugger.sendCommand('Network.getResponseBody', { requestId }),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error('getResponseBody 超时')), this.copyTimeoutMs)
        })
      ])
    } finally {
      if (timer !== undefined) clearTimeout(timer)
    }
  }

  /** Test seam: how many copies this tab is waiting on right now. A number that stays at the cap says why. */
  prefetchInFlight(tabId: number, target: NetworkTarget): number {
    return this.entry(tabId, target).prefetching.size
  }

  /**
   * Test seam: wait for the copies that are in flight.
   *
   * A test that reads before this resolves is testing a race, not the cache; a caller in the product never
   * needs it because a read that arrives too early simply finds nothing and answers as before.
   */
  async prefetchIdle(tabId: number, target: NetworkTarget): Promise<void> {
    const log = this.entry(tabId, target)
    while (log.prefetching.size > 0) await Promise.allSettled([...log.prefetching])
  }

  private onFailed(log: TabLog, payload: Record<string, unknown>): void {
    const entry = this.find(log, payload.requestId)
    if (entry === undefined) return
    entry.failed = typeof payload.errorText === 'string' ? payload.errorText : 'failed'
  }

  private find(log: TabLog, requestId: unknown): NetworkEntry | undefined {
    if (typeof requestId !== 'string') return undefined
    for (let index = log.entries.length - 1; index >= 0; index -= 1) {
      const entry = log.entries[index]
      if (entry !== undefined && entry.requestId === requestId) return entry
    }
    return undefined
  }
}

/**
 * What a caller has to know when the ring cannot contain the page's own load.
 *
 * Measured, not assumed (2026-12-11, Electron 45): the first navigation of a fresh webContents can issue
 * its parse-time XHRs before Chromium enables the Network domain for that renderer, and they are then
 * gone for good - no later `Network.enable` replays them. Every later navigation in the same tab is
 * captured, so this note only fires for that one case (a tab restored at launch, or a tab whose first
 * page was loaded by someone else).
 */
const documentNote = (log: TabLog): string | undefined => {
  if (log.documentSeen) return undefined
  let url = ''
  try {
    url = log.target.getURL()
  } catch {
    url = ''
  }
  if (url === '' || url === 'about:blank') return undefined
  return `这个页面的主文档在采集开始（${new Date(log.since).toISOString()}）之前就已加载，它自己发起的请求可能没有被记录；之后的请求都在。`
}

const viewOf = (entry: NetworkEntry): NetworkEntryView => {
  const limit = 120
  return {
    seq: entry.seq,
    requestId: entry.requestId,
    method: entry.method,
    status: entry.status,
    type: entry.type,
    mimeType: entry.mimeType,
    encodedDataLength: entry.encodedDataLength,
    ts: new Date(entry.ts).toISOString(),
    url: entry.url.length > limit ? entry.url.slice(0, limit) : entry.url,
    urlTruncated: entry.url.length > limit,
    failed: entry.failed ?? null,
    pending: entry.status === null && entry.failed === undefined
  }
}

const clamp = (value: number, low: number, high: number): number =>
  Number.isFinite(value) ? Math.min(high, Math.max(low, Math.trunc(value))) : low

function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message
  return String(error)
}
