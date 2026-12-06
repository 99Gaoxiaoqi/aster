/**
 * Looking at a site out of sight.
 *
 * Each look is a hidden, muted window that loads a page, reads what it shows of an account, and is
 * destroyed. Two sessions are used: yours (the page as you see it) and a blank in-memory one emptied
 * before each read. Only markers present in yours and not in the blank session count, so a site's own
 * "My account" link in both tells nothing.
 *
 * One look at a time, in the order asked: the pages are somebody's real sessions, and a burst of ten
 * hidden windows is a burst of ten page loads from one IP.
 */
import { BrowserWindow, type Session } from 'electron'
import { identityOf, showsYou, whoOf } from '../shared/signins'

const LOAD_TIMEOUT_MS = 45_000
/** After load, scripts get this long to draw who is there (a single-page app draws late). */
const READ_MS = 8_000

/**
 * Read in the page: the addresses written anywhere, and of the elements the page marks as the user's
 * (class, id, test id or label says avatar/user/profile/account) their short words, picture addresses
 * and profile links. Addresses lose their query (tokens and sizes). What is in the header or the top
 * of the page comes first; a feed's other people come last. This returns candidates, not a verdict -
 * the verdict is the comparison in `identityOf`.
 */
const READ_IDENTITY = `(() => {
  const MARK = /(avatar|user|profile|account|nick|member|uname|personal|whoami|signed-?in-?as|头像|用户|个人)/i
  const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\\.[A-Za-z0-9-]+)*\\.[A-Za-z]{2,}/g
  const top = []
  const rest = []
  let into = rest
  const add = (value) => {
    value = (value || '').replace(/\\s+/g, ' ').trim()
    if (value.length >= 3 && value.length <= 120 && !top.includes(value) && !rest.includes(value)) into.push(value)
  }
  const path = (value) => {
    try {
      const url = new URL(value, location.href)
      return /^https?:$/.test(url.protocol) && url.pathname.length > 1 ? url.host + url.pathname : ''
    } catch { return '' }
  }
  const visible = (element) => {
    const rect = element.getBoundingClientRect()
    return rect.width >= 1 && rect.height >= 1
  }
  into = top
  for (const match of (document.body ? document.body.innerText : '').match(EMAIL) || []) add(match)
  for (const element of document.querySelectorAll('[aria-label], [title], [alt]'))
    for (const attribute of ['aria-label', 'title', 'alt'])
      for (const match of (element.getAttribute(attribute) || '').match(EMAIL) || []) add(match)
  for (const element of document.querySelectorAll('[class], [id], [data-testid], [aria-label]')) {
    const classes = typeof element.className === 'string' ? element.className : (element.className && element.className.baseVal) || ''
    if (!MARK.test([classes, element.id, element.getAttribute('data-testid'), element.getAttribute('aria-label')].join(' '))) continue
    const onTop = !!element.closest('header, nav, [role="banner"], [role="navigation"]') || element.getBoundingClientRect().top < 160
    into = onTop ? top : rest
    const parts = [element, ...element.querySelectorAll('img, a[href]')].slice(0, 6)
    for (const part of parts) {
      if (part.tagName === 'IMG') { add(path(part.currentSrc || part.src)); add(part.getAttribute('alt')) }
      else if (part.tagName === 'A') add(path(part.href))
    }
    const text = visible(element) ? element.innerText : ''
    if (text && text.length <= 40 && !text.includes('\\n')) add(text)
    add(element.getAttribute('aria-label'))
    if (top.length + rest.length > 300) break
  }
  return { marks: top.concat(rest), ready: document.readyState === 'complete' }
})()`

export type Finding =
  | { state: 'in'; testUrl: string; identity: string[]; who: string | null }
  /** The page that showed you before shows no one: the site no longer knows you. */
  | { state: 'out'; testUrl: string }
  /** No page tried shows who is signed in. */
  | { state: 'none' }
  /** A page did not load. */
  | { state: 'unknown' }

interface Page {
  url: string
  marks: string[]
}

export interface TesterHost {
  /** The blank in-memory session, made once and emptied before each look. */
  blank(): Session
}

export class Tester {
  private chain: Promise<unknown> = Promise.resolve()
  private busy = 0
  private lastDone = 0

  constructor(
    private readonly session: Session,
    private readonly host: TesterHost
  ) {}

  /**
   * Whether a cookie changing in your session now may be a look's own doing: a look is running, or
   * ended just now. A look loads the site in your session, and the site renews its cookies as for any
   * visit; taken as news of a sign-in, that would have the site looked at again and again.
   */
  get looking(): boolean {
    return this.busy > 0 || Date.now() - this.lastDone < 10_000
  }

  get idle(): boolean {
    return this.busy === 0
  }

  /** A page in your session: whether it still shows who you are. */
  async look(url: string, identity: readonly string[]): Promise<'in' | 'missing' | 'unknown'> {
    const page = await this.queue(() => readPage(this.session, url)).catch(() => null)
    if (page === null) return 'unknown'
    return showsYou(page.marks, identity) ? 'in' : 'missing'
  }

  /**
   * Whether you are signed in to a site, who as, and which of its cookies carry it.
   *
   * Each candidate URL is read three times: yours, the blank session's, yours again. Only markers
   * steady across your two looks and absent from the blank one count. `shownOn` is the page that
   * showed you before - if that page now shows no one, that is evidence of being out rather than of
   * the page not telling.
   */
  find(site: string, urls: readonly string[], shownOn?: string | null): Promise<Finding> {
    return this.queue(async () => {
      const blank = this.host.blank()
      for (const url of urls) {
        const yours = await readPage(this.session, url).catch(() => null)
        if (yours === null) return { state: 'unknown' } as const
        await blank.clearStorageData().catch(() => undefined)
        const bare = await readPage(blank, url).catch(() => null)
        if (bare === null) return { state: 'unknown' } as const
        const again = await readPage(this.session, url).catch(() => null)
        if (again === null) return { state: 'unknown' } as const
        const identity = identityOf(yours.marks, again.marks, bare.marks)
        if (identity.length === 0) {
          if (url === shownOn) {
            console.warn(`[signins] ${site}: ${url} shows no one`)
            return { state: 'out', testUrl: url } as const
          }
          continue
        }
        console.warn(`[signins] ${site}: ${url} shows you (${identity.length} markers)`)
        return { state: 'in', testUrl: url, identity, who: whoOf(identity) } as const
      }
      return { state: 'none' } as const
    })
  }

  private queue<T>(run: () => Promise<T>): Promise<T> {
    this.busy += 1
    const result = this.chain.then(run)
    this.chain = result.catch(() => undefined)
    return result.finally(() => {
      this.busy -= 1
      this.lastDone = Date.now()
    })
  }
}

async function readPage(session: Session, url: string): Promise<Page> {
  let win: BrowserWindow | null = null
  try {
    win = new BrowserWindow({
      show: false,
      width: 1280,
      height: 800,
      // A hidden window still paints a frame before its page arrives; on Windows that is the
      // platform's default white, which is the flash this value exists to avoid in every window.
      backgroundColor: '#bdd9fa', // colour-literal:ok #bdd9fa --backboard: the same board every window starts on, and this one is never shown
      webPreferences: {
        session,
        sandbox: true,
        contextIsolation: true,
        backgroundThrottling: false,
        spellcheck: false
      }
    })
    const wc = win.webContents
    wc.setAudioMuted(true)
    wc.setWindowOpenHandler(() => ({ action: 'deny' }))
    wc.on('will-prevent-unload', (event) => event.preventDefault())
    wc.on('unresponsive', () => {
      if (win !== null && !win.isDestroyed()) win.destroy()
    })
    let timer: NodeJS.Timeout | undefined
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('timeout')), LOAD_TIMEOUT_MS)
    })
    try {
      await Promise.race([wc.loadURL(url), timeout])
    } finally {
      clearTimeout(timer)
    }
    const end = Date.now() + READ_MS
    let marks: string[] = []
    let last = ''
    await wait(1500)
    while (!wc.isDestroyed()) {
      const result: unknown = await wc.executeJavaScript(READ_IDENTITY, true).catch(() => null)
      if (result !== null && typeof result === 'object' && 'marks' in result && Array.isArray(result.marks)) {
        marks = result.marks.filter((value): value is string => typeof value === 'string')
        const key = marks.join('\n')
        const ready = 'ready' in result && result.ready === true
        if (ready && marks.length > 0 && key === last) break
        last = key
      }
      if (Date.now() >= end) break
      await wait(700)
    }
    if (wc.isDestroyed()) throw new Error('page closed')
    return { url: wc.getURL(), marks }
  } finally {
    if (win !== null && !win.isDestroyed()) win.destroy()
  }
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))
