/**
 * Sign-in tracking: what each site's sign-in is, when it ends, and when it stopped being true.
 *
 * Two sources of truth, deliberately unequal. Cookies answer "is there a credential and when does it
 * end"; a page loaded in a fresh session answers "does this site show me something it does not show a
 * stranger". A cookie alone can be a tracker; a name alone can be cached HTML; together they are the
 * only evidence strong enough to put a site in this list and call it signed in.
 *
 * Nothing here writes a cookie value. The session is asked for names and ends, and the tracker's own
 * shape cannot hold more (shared/signins.ts).
 */
import type { Session } from 'electron'
import type { SignInCookie, SignInRow, SignInSite, SignInState } from '../shared/signins'
import { redactCookies } from './login-state'
import { siteOfUrl } from './page-translate-model'
import {
  COOKIE_SETTLE_MS,
  FIRST_SCAN_MS,
  SCAN_EVERY_MS,
  authRows,
  blankSite,
  byNeed,
  expiryMsOf,
  liveAuthCookies,
  movedExpiry,
  nextMissed,
  noticeFor,
  renewalDue,
  signInStateOf
} from './signins-rules'
import { identityStillShown, uniqueIdentity, whoOf } from './signin-identity'
import type { SignInsStore } from './signins-store'

export interface SignInsHost {
  /** The list changed, for the settings page and the shell. */
  changed(rows: SignInRow[]): void
  /** A site is on screen in one of the person's tabs: news there is not news. */
  isOpen(site: string): boolean
  open(url: string): void
  /** Identity strings from one page load in the browsing session. */
  probe(url: string): Promise<string[] | null>
  /** The same page in a fresh in-memory session. */
  probeBlank(url: string): Promise<string[] | null>
  notify(row: SignInRow, kind: 'ended' | 'expiring'): void
  onBattery(): boolean
}

export class SignIns {
  private timer: NodeJS.Timeout | null = null
  private interval: NodeJS.Timeout | null = null
  private readonly settling = new Map<string, NodeJS.Timeout>()
  private readonly lastStates = new Map<string, SignInState>()
  /** Sites whose sign-in was just set and whose identity has not been found yet. */
  private readonly toFind = new Set<string>()
  private finding = false
  private disposed = false

  constructor(
    private readonly session: Session,
    private readonly store: SignInsStore,
    private readonly host: SignInsHost
  ) {}

  install(): void {
    this.session.cookies.on('changed', this.onCookie)
    this.timer = setTimeout(() => {
      void this.scan()
    }, FIRST_SCAN_MS)
    this.timer.unref()
    this.interval = setInterval(() => {
      void this.scan()
    }, SCAN_EVERY_MS)
    this.interval.unref()
    void this.publish(false)
  }

  dispose(): void {
    this.disposed = true
    this.session.cookies.off('changed', this.onCookie)
    if (this.timer !== null) clearTimeout(this.timer)
    if (this.interval !== null) clearInterval(this.interval)
    for (const handle of this.settling.values()) clearTimeout(handle)
    this.settling.clear()
    this.timer = null
    this.interval = null
  }

  private readonly onCookie = (
    _event: Electron.Event,
    cookie: Electron.Cookie,
    _cause: string,
    removed: boolean
  ): void => {
    if (!cookie.name) return
    const site = this.siteOfDomain(cookie.domain ?? '')
    if (site === null) return
    const row = this.find(site)
    // A removed credential is the one event that can mean "signed out", so it is not skipped. An
    // unknown site only arrives by being set; a removal there is a cookie this list never had.
    if (row === undefined) {
      if (!removed) void this.considerNewSite(site)
      return
    }
    clearTimeout(this.settling.get(site))
    const handle = setTimeout(() => {
      this.settling.delete(site)
      void this.refreshSite(site).then(() => {
        if (this.find(site)?.identity.length === 0) this.findSoon(site)
        return this.publish()
      })
    }, COOKIE_SETTLE_MS)
    handle.unref()
    this.settling.set(site, handle)
  }

  private siteOfDomain(domain: string): string | null {
    const host = domain.trim().replace(/^\./, '').toLowerCase()
    return host === '' ? null : siteOfUrl(`https://${host}/`)
  }

  private find(site: string): SignInSite | undefined {
    return this.store.get().sites.find((row) => row.site === site)
  }

  private update(site: string, patch: Partial<SignInSite>): void {
    const current = this.find(site)
    if (current === undefined) return
    this.store.update({
      sites: this.store.get().sites.map((row) => (row.site === site ? { ...row, ...patch } : row))
    })
  }

  /** The auth cookies of one site, redacted and live, as the session has them now. */
  private async authOf(site: string): Promise<SignInCookie[]> {
    const raw = await this.session.cookies.get({ domain: site }).catch(() => [] as Electron.Cookie[])
    const nowSeconds = Math.floor(Date.now() / 1000)
    return authRows(liveAuthCookies(redactCookies(raw), nowSeconds))
  }

  /**
   * Re-read a known site's cookies: the list is the evidence, and the end can move when the person
   * visits (which is what "sliding" means in practice).
   */
  private async refreshSite(site: string, checked = false): Promise<void> {
    const row = this.find(site)
    if (row === undefined) return
    const auth = await this.authOf(site)
    const beforeExpiry = expiryMsOf(row.auth)
    const afterExpiry = expiryMsOf(auth)
    const now = Date.now()
    this.update(site, {
      auth,
      missed: nextMissed(row.missed, auth.length > 0),
      slides: movedExpiry(beforeExpiry, afterExpiry) ? true : row.slides,
      ...(checked ? { lastCheckedAt: now } : {})
    })
  }

  /** A site the person is on: this visit is what keeps a sliding sign-in going. */
  visited(url: string, title: string): void {
    const site = siteOfUrl(url)
    if (site === null) return
    const row = this.find(site)
    if (row !== undefined) {
      this.update(site, { lastVisitAt: Date.now(), title: title || row.title })
      void this.refreshSite(site).then(() => {
        if (this.find(site)?.identity.length === 0) this.findSoon(site)
        return this.publish()
      })
      return
    }
    if (this.store.get().ignored.includes(site)) return
    void this.considerNewSite(site, url, title)
  }

  /** A site not on the list becomes one when its session already holds an auth-looking cookie. */
  private async considerNewSite(site: string, pageUrl?: string, title?: string): Promise<void> {
    if (this.find(site) !== undefined || this.store.get().ignored.includes(site)) return
    const auth = await this.authOf(site)
    if (auth.length === 0) return
    const now = Date.now()
    const url = pageUrl ?? `https://${site}/`
    const row = { ...blankSite(site, url, title || site, now), auth, heldIn: 'cookies' as const }
    this.store.update({ sites: [...this.store.get().sites, row] })
    await this.publish()
    this.findSoon(site)
  }

  private findSoon(site: string): void {
    this.toFind.add(site)
    if (this.finding) return
    this.finding = true
    void (async () => {
      try {
        for (const next of this.toFind) {
          this.toFind.delete(next)
          await this.checkSite(next)
        }
      } finally {
        this.finding = false
      }
    })()
  }

  /**
   * Ask the site itself, side by side. A user-only identity is the strongest evidence; an auth
   * cookie keeps the row signed in but `heldIn` says the evidence was the cookie, not the page.
   */
  async checkSite(site: string): Promise<void> {
    const row = this.find(site)
    if (row === undefined) return
    await this.refreshSite(site, true)
    const current = this.find(site)
    if (current === undefined) return
    if (current.auth.length === 0 && current.identity.length === 0) {
      await this.publish()
      return
    }
    const url = current.url || `https://${site}/`
    const yours = await this.host.probe(url)
    let identity = current.identity
    let heldIn = current.heldIn
    let missed = current.missed
    if (yours !== null) {
      const blank = await this.host.probeBlank(url)
      // A blank probe that failed proves nothing. Treating an empty list as "the stranger saw
      // nothing" would make every shared navigation label look like the person's own name.
      const unique = blank === null ? [] : uniqueIdentity(yours, blank)
      if (unique.length > 0) {
        identity = unique
        heldIn = 'page'
        missed = 0
      } else if (identityStillShown(yours, current.identity)) {
        heldIn = 'page'
        missed = 0
      } else if (current.auth.length === 0) {
        missed = nextMissed(current.missed, false)
      }
    }
    this.update(site, {
      identity,
      who: whoOf(identity),
      heldIn,
      missed,
      lastCheckedAt: Date.now(),
      ...(identity.length > 0 && current.identity.length === 0 ? { since: Date.now() } : {})
    })
    await this.publish()
  }

  /** A list read, with live state from the session's cookies. Nothing is persisted by this call. */
  async rows(): Promise<SignInRow[]> {
    const now = Date.now()
    const rows = await Promise.all(
      this.store.get().sites.map(async (row): Promise<SignInRow> => {
        const auth = await this.authOf(row.site)
        const expiresAt = expiryMsOf(auth)
        return {
          ...row,
          auth,
          expiresAt,
          state: signInStateOf(auth.length, expiresAt, row.missed, now)
        }
      })
    )
    return rows.sort(byNeed)
  }

  private async publish(notify = true): Promise<void> {
    if (this.disposed) return
    const rows = await this.rows()
    this.host.changed(rows)
    for (const row of rows) {
      const before = this.lastStates.get(row.site) ?? null
      this.lastStates.set(row.site, row.state)
      if (!notify) continue
      const kind = noticeFor(before, row.state, this.host.isOpen(row.site))
      if (kind !== null) this.host.notify(row, kind)
    }
  }

  /** Every two hours: ends, renewals, and the one-time identity search for a new row. */
  async scan(): Promise<void> {
    if (this.disposed) return
    for (const row of this.store.get().sites) {
      await this.refreshSite(row.site)
      if (row.identity.length === 0) this.findSoon(row.site)
    }
    const now = Date.now()
    const battery = this.host.onBattery()
    for (const row of await this.rows()) {
      if (!renewalDue(row, now, this.host.isOpen(row.site), battery)) continue
      await this.host.probe(row.url)
      this.update(row.site, { lastRenewedAt: Date.now(), lastVisitAt: Date.now() })
      await this.refreshSite(row.site)
    }
    await this.publish()
  }

  async remove(site: string): Promise<SignInRow[]> {
    const data = this.store.get()
    this.store.set({
      sites: data.sites.filter((row) => row.site !== site),
      ignored: data.ignored.includes(site) ? data.ignored : [...data.ignored, site]
    })
    this.lastStates.delete(site)
    await this.publish()
    return this.rows()
  }

  async addByHand(url: string, title: string): Promise<SignInRow[]> {
    const site = siteOfUrl(url)
    if (site === null) return this.rows()
    const data = this.store.get()
    const sites = data.sites.some((row) => row.site === site)
      ? data.sites
      : [...data.sites, blankSite(site, url, title || site, Date.now())]
    this.store.set({ sites, ignored: data.ignored.filter((entry) => entry !== site) })
    this.findSoon(site)
    await this.publish()
    return this.rows()
  }

  async setKeepAlive(site: string, keepAlive: boolean): Promise<SignInRow[]> {
    this.update(site, { keepAlive })
    await this.publish()
    return this.rows()
  }

  async renewNow(site: string): Promise<SignInRow[]> {
    const row = this.find(site)
    if (row === undefined) return this.rows()
    if (row.identity.length === 0 && row.auth.length === 0) {
      await this.checkSite(site)
    } else {
      await this.host.probe(row.url)
      this.update(site, { lastRenewedAt: Date.now(), lastVisitAt: Date.now() })
      await this.refreshSite(site, true)
      await this.publish()
    }
    return this.rows()
  }

  open(site: string): void {
    const row = this.find(site)
    if (row !== undefined) this.host.open(row.url)
  }
}
