/**
 * Sign-ins: the list, the two-hour scan, renewals, and the word when one lapses.
 *
 * The evidence model is in `shared/signins.ts` and the looks in `signins-tester.ts`; this file is the
 * management: it decides when to look, what a look's answer means for the list, when a sliding
 * sign-in is renewed, and when the person is told something they cannot see for themselves.
 *
 * Three rules shape every branch below:
 *
 *   A look's own page is not news. Loading a site in your session makes it renew its cookies exactly
 *   as a visit does; without the `tester.looking` guard that would be read as a sign-in and the site
 *   would be looked at again forever.
 *
 *   Nothing is guessed. A removed site stays removed; a sign-in is only recorded when a page showed
 *   you and a blank session did not; a sign-in is only declared over when its cookies are gone OR a
 *   second look fails.
 *
 *   Values never persist. `auth` holds cookie names, domains and paths; every comparison against the
 *   live jar happens in this process and only produces booleans.
 */
import { Notification, powerMonitor, type Cookie, type Session, type WebContents } from 'electron'
import {
  MISSES_OUT,
  bySiteNeed,
  cookieKey,
  dueForRenewal,
  endOf,
  homeOf,
  isIdentityProvider,
  looksLikeSignIn,
  notificationFor,
  renewalSlides,
  sameCookie,
  signInCookiesOf,
  signInState,
  siteOf,
  TRACKER,
  type SignInRow,
  type SignInSite,
  type SignInState
} from '../shared/signins'
import type { SignInsStore } from './signins-store'
import { Tester, type Finding } from './signins-tester'

/** A sign-in page, a provider's round trip counts this long after. */
const CONTEXT_MS = 5 * 60_000
/** Cookies set together are gathered this long, then looked at once. */
const SETTLE_MS = 3_000
/** How often the list is scanned: every two hours. */
const LOOK_EVERY_MS = 2 * 3600_000
/** After launch, a while for the person first. */
const FIRST_LOOK_MS = 90_000
/** A site whose sign-in is not known yet is looked at again no sooner than this. */
const FIND_AGAIN_MS = 6 * 3600_000
/** A site setting a lasting cookie on screen is looked at no more often than this. */
const ASK_AGAIN_MS = 30 * 60_000

export interface SignInsHost {
  /** Open a site in a tab (a notification's click). */
  open(url: string): void
  /** The list changed. */
  changed(rows: SignInRow[]): void
  /** The interface language, for the notification copy. */
  language(): 'zh-CN' | 'en'
  /** A blank in-memory session: same identity/proxy, no cookies. */
  blank(): Session
}

interface TabPlace {
  site: string
  url: string
  title: string
  /** The site whose sign-in page (or a provider's on its behalf) this tab was on, and when. */
  signingIn: { site: string; at: number } | null
}

export class SignIns {
  private readonly tester: Tester
  private readonly places = new Map<number, TabPlace>()
  /** Sites on screen, by webContents id. */
  private readonly openTabs = new Map<number, string>()
  /** The cookies each site set lately, and when: what a sign-in just now is made of. */
  private readonly setLately = new Map<string, Map<string, number>>()
  /** Sites to find the sign-in of, in turn. */
  private readonly toFind = new Set<string>()
  private finding = false
  private readonly settling = new Map<string, NodeJS.Timeout>()
  /** How each site stood when last told; a change to a worse state is news. */
  private readonly told = new Map<string, SignInState>()
  private readonly warned = new Set<string>()
  private readonly asked = new Map<string, number>()
  private timer: NodeJS.Timeout | null = null
  private publishing: NodeJS.Timeout | null = null
  private removed: SignInSite | null = null
  private readonly rowCache = new Map<string, SignInRow>()

  constructor(
    private readonly session: Session,
    private readonly store: SignInsStore,
    private readonly host: SignInsHost
  ) {
    this.tester = new Tester(session, { blank: () => host.blank() })
  }

  install(): void {
    this.session.cookies.on('changed', this.onCookie)
    powerMonitor.on('resume', this.onResume)
    // How each stood at launch: only a change from here is news.
    void this.rows().then((rows) => rows.forEach((row) => this.told.set(row.site, row.state)))
    this.later(FIRST_LOOK_MS)
  }

  dispose(): void {
    this.session.cookies.off('changed', this.onCookie)
    powerMonitor.off('resume', this.onResume)
    clearTimeout(this.timer ?? undefined)
    clearTimeout(this.publishing ?? undefined)
    for (const timer of this.settling.values()) clearTimeout(timer)
    this.timer = null
    this.publishing = null
    this.settling.clear()
  }

  private readonly onCookie = (
    _event: Electron.Event,
    cookie: Cookie,
    cause: string,
    removed: boolean
  ): void => {
    const site = siteOf(cookie.domain ?? '')
    if (site === '') return
    // A look's own page renewing the site's cookies is no news, unless the person is signing in there.
    if (this.tester.looking && !this.signingIn(site)) return
    if (!removed) this.noteSet(site, cookie)
    const known = this.find(site)
    const own = known !== undefined && known.auth.some((entry) => sameCookie(entry, cookie))
    if (known !== undefined && own) {
      if (removed) {
        // Replaced is a renewal; deleted or ended is gone - unless the site moved its sign-in to
        // other cookies, which a look tells.
        if (cause !== 'overwrite') this.settle(site, () => this.gone(site))
      } else {
        this.settle(site, () => ((this.find(site)?.missed ?? 0) > 0 ? this.findSoon(site) : this.renewedBy(site)))
      }
      return
    }
    if (removed || TRACKER.test(cookie.name)) return
    const row = this.row(site)
    if (known !== undefined ? row?.state === 'signedIn' : this.store.get().ignored.includes(site)) return
    // A lasting script-proof cookie set while the site is on screen (a QR code scanned on a phone
    // signs in with no page of its own), or a cookie set during a sign-in: worth a look.
    const onScreen = cookie.httpOnly === true && cookie.session !== true && this.isOpen(site)
    const quiet = Date.now() - (this.asked.get(site) ?? 0) > ASK_AGAIN_MS
    if (!this.signingIn(site) && !(onScreen && quiet)) return
    this.asked.set(site, Date.now())
    this.settle(site, () => this.findSoon(site))
  }

  private readonly onResume = (): void => this.later(FIRST_LOOK_MS)

  // ── Watching tabs ──────────────────────────────────────────────────────────────────

  /** A regular window's tab: where it goes keeps sliding sign-ins alive and reveals sign-ins. */
  watchTab(wc: WebContents): void {
    const tabId = wc.id
    const go = (url: string): void => {
      const before = this.places.get(tabId)
      const site = siteOf(url)
      if (site === '') return
      let signingIn = before?.signingIn ?? null
      if (signingIn !== null && Date.now() - signingIn.at > CONTEXT_MS) signingIn = null
      if (isIdentityProvider(url)) {
        if (before !== undefined && before.site !== site) signingIn = { site: before.site, at: Date.now() }
      } else if (looksLikeSignIn(url)) {
        signingIn = { site, at: Date.now() }
      }
      this.places.set(tabId, { site, url, title: wc.getTitle(), signingIn })
      this.openTabs.set(tabId, site)
      this.visited(site)
    }
    wc.on('did-navigate', (_event, url) => go(url))
    wc.on('did-navigate-in-page', (_event, url, isMainFrame) => {
      if (isMainFrame) go(url)
    })
    wc.on('did-redirect-navigation', (details) => {
      if (!details.isMainFrame) return
      const before = this.places.get(tabId)
      const site = siteOf(details.url)
      // A page of a tracked site sent to its sign-in page: maybe you are out - look.
      if (before !== undefined && site === before.site && this.find(site) !== undefined && looksLikeSignIn(details.url)) {
        if (!looksLikeSignIn(before.url)) void this.check(site)
      }
    })
    wc.on('page-title-updated', (_event, title) => {
      const place = this.places.get(tabId)
      if (place !== undefined) place.title = title
    })
    wc.once('destroyed', () => {
      this.places.delete(tabId)
      this.openTabs.delete(tabId)
    })
  }

  private visited(site: string): void {
    if (this.find(site) === undefined) return
    this.update(site, { lastVisitAt: Date.now() })
    this.publishSoon()
  }

  private isOpen(site: string): boolean {
    for (const value of this.openTabs.values()) if (value === site) return true
    return false
  }

  /** Whether its page still says you are in (a sign-in page came up): asked and settled side by side. */
  private async check(site: string): Promise<void> {
    const known = this.find(site)
    if (known === undefined) return
    if (known.testUrl === null || known.identity.length === 0) return this.findSoon(site)
    await this.looked(site, await this.tester.look(known.testUrl, known.identity))
  }

  // ── The scan ───────────────────────────────────────────────────────────────────────

  private later(ms: number): void {
    clearTimeout(this.timer ?? undefined)
    this.timer = setTimeout(() => void this.look(), ms)
  }

  /** One round: how each stands, unknown sign-ins, renewals due. */
  private async look(): Promise<void> {
    try {
      await this.publish()
      const now = Date.now()
      for (const site of this.store.get().sites) {
        const stale = site.checkedAt === null || now - site.checkedAt > FIND_AGAIN_MS
        if ((site.heldIn === null || site.identity.length === 0) && stale) this.findSoon(site.site)
      }
      await this.drain()
      for (const site of this.due()) await this.renew(site)
    } finally {
      this.later(LOOK_EVERY_MS)
    }
  }

  private due(): SignInSite[] {
    return dueForRenewal(
      this.store.get().sites,
      (site) => this.row(site),
      new Set(this.openTabs.values()),
      Date.now(),
      powerMonitor.isOnBatteryPower()
    )
  }

  /**
   * Visit the page that showed you, out of sight: whether it still does, and whether the visit moved
   * the sign-in's end. A fixed end is not visited to be renewed - a visit cannot move it.
   */
  private async renew(site: SignInSite): Promise<void> {
    const before = endOf(site.auth, await this.jar(site.site))
    const answer = await this.tester.look(site.testUrl ?? site.url, site.identity)
    const after = endOf(site.auth, await this.jar(site.site))
    const now = Date.now()
    this.update(site.site, {
      lastRenewedAt: now,
      slides: renewalSlides(before, after, answer, now, site.slides),
      ...(answer === 'in' ? { lastVisitAt: now } : {})
    })
    await this.looked(site.site, answer)
  }

  /**
   * What a look in your session alone found. In: seen. Missing: a first miss, settled side by side
   * because you may be on another page now; only the side-by-side look can say out.
   */
  private async looked(site: string, answer: 'in' | 'missing' | 'unknown'): Promise<void> {
    if (answer === 'unknown') return
    const now = Date.now()
    if (answer === 'in') {
      this.update(site, { lastCheckedAt: now, seenAt: now, missed: 0 })
      return this.publish()
    }
    const known = this.find(site)
    if (known === undefined) return
    this.update(site, { lastCheckedAt: now, missed: Math.max(known.missed, 1) })
    const shownOn = known.identity.length > 0 ? known.testUrl : null
    await this.found(site, await this.tester.find(site, this.pagesOf(site), shownOn))
  }

  // ── Finding a sign-in ──────────────────────────────────────────────────────────────

  private findSoon(site: string): void {
    this.toFind.add(site)
    void this.drain()
  }

  private async drain(): Promise<void> {
    if (this.finding) return
    this.finding = true
    try {
      for (const site of this.toFind) {
        this.toFind.delete(site)
        const known = this.find(site)
        if (known === undefined && this.store.get().ignored.includes(site)) continue
        const place = [...this.places.values()].find((entry) => entry.site === site)
        const found = await this.tester.find(site, this.pagesOf(site, place?.url), known?.testUrl ?? null)
        await this.found(site, found, place)
      }
    } finally {
      this.finding = false
    }
  }

  /** The pages of a site that may tell a sign-in, best first (at most three). */
  private pagesOf(site: string, seen?: string): string[] {
    const known = this.find(site)
    const pages = [
      known?.testUrl,
      seen !== undefined && !looksLikeSignIn(seen) ? homeOf(seen) : null,
      known?.url,
      `https://${site}/`
    ].filter((url): url is string => url !== undefined && url !== null && /^https?:/.test(url))
    return [...new Set(pages)].slice(0, 3)
  }

  /** A look's answer, into the list. */
  private async found(
    site: string,
    finding: Finding,
    place?: { url: string; title: string }
  ): Promise<void> {
    const known = this.find(site)
    const now = Date.now()
    if (finding.state === 'in') {
      const again = known === undefined || known.heldIn === null || this.row(site)?.state === 'signedOut'
      const { auth, heldIn } = signInCookiesOf(await this.jar(site), this.setAtSignIn(site), known?.auth)
      const learned = {
        testUrl: finding.testUrl,
        identity: finding.identity,
        who: finding.who,
        auth,
        heldIn,
        lastCheckedAt: now,
        seenAt: now,
        missed: 0,
        ...(again ? { since: now, slides: null } : {})
      }
      if (known !== undefined) this.update(site, learned)
      else if (!this.store.get().ignored.includes(site)) {
        const url = place !== undefined ? homeOf(place.url) : `https://${site}/`
        const blank: SignInSite = {
          site,
          url,
          title: place?.title || site,
          addedAt: now,
          since: now,
          testUrl: null,
          identity: [],
          who: null,
          auth: [],
          heldIn: null,
          slides: null,
          keepAlive: true,
          lastVisitAt: now,
          lastRenewedAt: null,
          lastCheckedAt: null,
          seenAt: null,
          missed: 0
        }
        const entry: SignInSite = { ...blank, ...learned }
        this.store.update({ sites: [...this.store.get().sites, entry], ignored: this.store.get().ignored })
      }
    } else if (known !== undefined && finding.state === 'out') {
      this.update(site, { lastCheckedAt: now, missed: Math.max(known.missed, MISSES_OUT) })
    } else if (known !== undefined && finding.state === 'none') {
      // Its pages do not tell: kept as it is, looked at again later.
      this.update(site, { lastCheckedAt: now })
    }
    await this.publish()
  }

  // ── Cookies ────────────────────────────────────────────────────────────────────────

  private noteSet(site: string, cookie: Cookie): void {
    const now = Date.now()
    const set = this.setLately.get(site) ?? new Map<string, number>()
    set.set(cookieKey(cookie), now)
    this.setLately.set(site, set)
    for (const [entry, keys] of this.setLately) {
      for (const [key, at] of keys) if (now - at > CONTEXT_MS) keys.delete(key)
      if (keys.size === 0) this.setLately.delete(entry)
    }
  }

  /** Signed in just now: the cookies the site set meanwhile. Null otherwise. */
  private setAtSignIn(site: string): Set<string> | null {
    const lately = Date.now() - (this.asked.get(site) ?? 0) < CONTEXT_MS
    if (!this.signingIn(site) && !lately) return null
    return new Set(this.setLately.get(site)?.keys() ?? [])
  }

  /** Its sign-in's cookies changed: an end further off is a renewal, and it slides. */
  private async renewedBy(site: string): Promise<void> {
    const known = this.find(site)
    if (known === undefined) return
    const before = this.row(site)?.expiresAt ?? null
    const after = endOf(known.auth, await this.jar(site))
    if (before !== null && after !== null && after > before + 60_000 && known.slides !== true) {
      this.update(site, { slides: true })
    }
    await this.publish()
  }

  /** A cookie of its sign-in gone: out - unless a look finds it signed in with other cookies now. */
  private async gone(site: string): Promise<void> {
    const known = this.find(site)
    if (known === undefined) return
    if (signInState(known, await this.jar(site)).state !== 'signedOut') return this.publish()
    const shownOn = known.identity.length > 0 ? known.testUrl : null
    await this.found(site, await this.tester.find(site, this.pagesOf(site), shownOn))
  }

  private signingIn(site: string): boolean {
    const now = Date.now()
    for (const place of this.places.values()) {
      if (place.signingIn?.site === site && now - place.signingIn.at < CONTEXT_MS) return true
    }
    return false
  }

  private settle(site: string, then: () => unknown): void {
    clearTimeout(this.settling.get(site) ?? undefined)
    this.settling.set(
      site,
      setTimeout(() => {
        this.settling.delete(site)
        void then()
      }, SETTLE_MS)
    )
  }

  // ── The list ───────────────────────────────────────────────────────────────────────

  private find(site: string): SignInSite | undefined {
    return this.store.get().sites.find((entry) => entry.site === site)
  }

  private update(site: string, patch: Partial<SignInSite>): void {
    this.store.update({
      sites: this.store.get().sites.map((entry) => (entry.site === site ? { ...entry, ...patch } : entry)),
      ignored: this.store.get().ignored
    })
  }

  private async jar(site: string): Promise<Cookie[]> {
    return this.session.cookies.get({ domain: site }).catch(() => [])
  }

  private row(site: string): SignInRow | undefined {
    return this.rowCache.get(site)
  }

  async rows(): Promise<SignInRow[]> {
    const rows = await Promise.all(
      this.store.get().sites.map(async (site): Promise<SignInRow> => ({
        ...site,
        ...signInState(site, await this.jar(site.site))
      }))
    )
    this.rowCache.clear()
    for (const row of rows) this.rowCache.set(row.site, row)
    return rows.sort(bySiteNeed)
  }

  /** How one site stands (a page's toolbar), or null when it is not tracked. */
  async rowFor(url: string): Promise<SignInRow | null> {
    const site = siteOf(url)
    const known = site === '' ? undefined : this.find(site)
    return known === undefined ? null : { ...known, ...signInState(known, await this.jar(site)) }
  }

  private publishSoon(): void {
    if (this.publishing !== null) return
    this.publishing = setTimeout(() => {
      this.publishing = null
      void this.publish()
    }, 1_000)
  }

  private async publish(): Promise<void> {
    const rows = await this.rows()
    this.host.changed(rows)
    for (const row of rows) {
      const before = this.told.get(row.site)
      this.told.set(row.site, row.state)
      if (row.state === 'signedIn') this.warned.delete(row.site)
      const notify = notificationFor(row, before, this.warned.has(row.site), this.isOpen(row.site))
      if (notify === null) continue
      if (notify === 'expiring') this.warned.add(row.site)
      this.notify(row, notify)
    }
  }

  private notify(row: SignInRow, kind: 'signedOut' | 'expiring'): void {
    if (!Notification.isSupported()) return
    const english = this.host.language() === 'en'
    const when =
      row.expiresAt === null
        ? ''
        : new Date(row.expiresAt).toLocaleString(english ? 'en' : 'zh-CN', {
            month: 'short',
            day: 'numeric',
            hour: '2-digit',
            minute: '2-digit'
          })
    const note = new Notification({
      title:
        kind === 'signedOut'
          ? english
            ? `You’re signed out of ${row.site}`
            : `已退出 ${row.site} 的登录`
          : english
            ? `Your sign-in to ${row.site} ends soon`
            : `${row.site} 的登录即将到期`,
      body:
        kind === 'signedOut'
          ? english
            ? 'Open it to sign in again.'
            : '打开站点可以重新登录。'
          : english
            ? `It ends ${when} and cannot be renewed: sign in again then.`
            : `将在 ${when} 到期，且无法自动续期：到时请重新登录。`,
      silent: true
    })
    note.on('click', () => this.host.open(row.url))
    note.show()
  }

  // ── What the person does ───────────────────────────────────────────────────────────

  /** Track the site of `url` by hand, and look at it now. */
  async addByHand(url: string, title: string): Promise<void> {
    const site = siteOf(url)
    if (site === '') throw new Error('Not a website')
    this.store.update({ sites: this.store.get().sites, ignored: this.store.get().ignored.filter((entry) => entry !== site) })
    if (this.find(site) === undefined) {
      const now = Date.now()
      this.store.update({
        sites: [
          ...this.store.get().sites,
          {
            site,
            url: homeOf(url),
            title: title || site,
            addedAt: now,
            since: now,
            testUrl: null,
            identity: [],
            who: null,
            auth: [],
            heldIn: null,
            slides: null,
            keepAlive: true,
            lastVisitAt: now,
            lastRenewedAt: null,
            lastCheckedAt: null,
            seenAt: null,
            missed: 0
          }
        ],
        ignored: this.store.get().ignored
      })
    }
    await this.publish()
    this.findSoon(site)
  }

  /** Off the list, and not added again by itself. */
  async remove(site: string): Promise<void> {
    const current = this.store.get()
    this.removed = current.sites.find((entry) => entry.site === site) ?? null
    const ignored = current.ignored.includes(site) ? current.ignored : [...current.ignored, site]
    this.store.set({ sites: current.sites.filter((entry) => entry.site !== site), ignored })
    this.told.delete(site)
    await this.publish()
  }

  /** Undo the last removal: the site back as it was, and found again by itself. */
  async restore(site: string): Promise<void> {
    const back = this.removed
    if (back === null || back.site !== site) return
    this.removed = null
    const current = this.store.get()
    this.store.set({
      sites: current.sites.some((entry) => entry.site === site) ? current.sites : [...current.sites, back],
      ignored: current.ignored.filter((entry) => entry !== site)
    })
    await this.publish()
  }

  async setKeepAlive(site: string, keepAlive: boolean): Promise<void> {
    this.update(site, { keepAlive: keepAlive === true })
    await this.publish()
  }

  /** Look now: a visit when the sign-in is known, otherwise find it. */
  async renewNow(site: string): Promise<void> {
    const known = this.find(site)
    if (known === undefined) return
    if (known.heldIn === null) return this.findSoon(site)
    await this.renew(known)
  }

  open(site: string): void {
    const known = this.find(site)
    if (known !== undefined) this.host.open(known.url)
  }
}
