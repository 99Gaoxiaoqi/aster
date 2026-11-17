/**
 * The identity Aster presents to a site, as one set of values that agree with each other.
 *
 * Why a set and not a User-Agent: Electron's UA names Electron and the app, so the UA has to be reduced to
 * Chrome's - but a reduced UA alone is what makes a browser look *embedded*. A sign-in page reads three
 * things a server cannot hide - the UA string, the Accept-Language header and `window.chrome.app` - and a
 * Chrome-shaped UA whose `chrome` object has no `app` is exactly the fingerprint of an in-app webview, so
 * Google answers `/v3/signin/rejected` ("This browser or app may not be secure"). Measured upstream: the
 * laundered UA alone was refused every time; the same UA with `chrome.app` present passed. So the pieces
 * are built together and checked together; shipping any two of the three is a state that must not be
 * expressible by accident.
 *
 * Two decisions worth writing down:
 *
 *   A UA that cannot be parsed is returned untouched. Inventing a Chrome version for a string we did not
 *   understand would produce an identity that is convincing and wrong - and wrong in the direction that
 *   neither the user nor a log can see. Unchanged is honest and visible.
 *
 *   The script only fills what is missing. An extension may already have put members on `window.chrome`;
 *   replacing the object wholesale would break the extension for a header nobody can see, and the page's
 *   own `chrome.app` (where it has one) is a better source than ours.
 *
 * Nothing here imports Electron: the values are plain strings and the caller owns the session, the
 * preload and the header plumbing.
 */

/** Chrome's UA shape, which is also what its reduced UA (major.0.0.0) reports. */
const CHROME_TOKEN = /Chrome\/(\d{1,4})(?:\.\d+){0,3}/

/**
 * The platform group: the parenthesised token straight after `Mozilla/5.0`.
 *
 * Anchored rather than "the first parentheses in the string", because a UA without a platform group still
 * has one - `(KHTML, like Gecko)` - and reading that as the platform builds a UA that claims to run on a
 * rendering engine.
 */
const PLATFORM_TOKEN = /^Mozilla\/[\d.]+\s*\(([^()]*)\)/

/** Chrome's own reduced form: the major version, then zeros. */
const chromeUa = (platform: string, major: string): string =>
  `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${major}.0.0.0 Safari/537.36`

/** Compare two header values without caring about case or spacing, which no site cares about either. */
const loose = (value: string): string => value.trim().toLowerCase().replace(/\s+/g, '')

/**
 * Reduce a UA to the shape stock Chrome reports, or return it untouched when it cannot be read.
 *
 * What is kept is the platform group - Electron's UA carries Chromium's own token, so it is the one part
 * of the string that is true - and the Chrome major version. What goes is everything appended after it:
 * `Electron/45.3.2`, the app's own `Aster/0.25.0`, and the full four-part Chrome version, which stock
 * Chrome no longer sends.
 *
 * An already-reduced UA is returned by identity rather than rebuilt to the same text: callers compare
 * strings to decide whether anything changed, and a rebuild would make every call look like work.
 */
export const chromeUserAgent = (currentUserAgent: string): string => {
  const chrome = CHROME_TOKEN.exec(currentUserAgent)
  if (chrome === null) return currentUserAgent
  const major = chrome[1] ?? ''
  // `Chrome/` followed by something that is not a version (a build tag, a placeholder) is not a version
  // to claim. A one-digit major is left to the same rule.
  if (!/^\d{2,4}$/.test(major)) return currentUserAgent
  const platform = (PLATFORM_TOKEN.exec(currentUserAgent)?.[1] ?? '').trim()
  if (platform === '') return currentUserAgent
  const reduced = chromeUa(platform, major)
  return loose(reduced) === loose(currentUserAgent) ? currentUserAgent : reduced
}

/** What a profile with nothing to say reports. Also the fallback when the locale is unreadable. */
const FALLBACK_LANGUAGES = ['en-US', 'en']

/** `zh_cn` and `zh-CN` are the same locale; a region is upper case and a script is capitalised. */
const normaliseTag = (tag: string): string =>
  tag
    .split('-')
    .map((part, index) => {
      if (index === 0) return part.toLowerCase()
      if (/^[A-Za-z]{2}$/.test(part)) return part.toUpperCase()
      if (/^[A-Za-z]{4}$/.test(part)) return part.charAt(0).toUpperCase() + part.slice(1).toLowerCase()
      return part.toLowerCase()
    })
    .join('-')

/**
 * The tags a Chrome profile would advertise for `locale`, most preferred first.
 *
 * Chrome sends the full tag, then its base language, then English: a `zh-CN` profile reports
 * `zh-CN,zh;q=0.9,en;q=0.8`. Reporting only the full tag is a difference a site can read, which defeats
 * the point of matching Chrome at all. Exported because `navigator.languages` has to repeat this list -
 * a header that disagrees with the page's own array is the same mismatch in another place.
 */
export const languageTags = (locale: string): string[] => {
  // A caller may hand us a whole header ("zh-CN,zh;q=0.9") rather than a locale; take the first tag. A
  // real tag never contains whitespace, so one that does is not a locale to build a list from.
  const bare = (locale.split(/[;,]/)[0] ?? '').trim().replace(/_/g, '-')
  if (!/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(bare)) return [...FALLBACK_LANGUAGES]
  const tag = normaliseTag(bare)
  const base = tag.split('-')[0] ?? ''
  const tags = [tag]
  if (base !== '' && base !== tag) tags.push(base)
  if (!tags.includes('en')) tags.push('en')
  return tags
}

/** Chrome's q-value ladder: the first tag carries none, the rest step down by a tenth, never below 0.1. */
const quality = (index: number): string => Math.max(0.1, 1 - index * 0.1).toFixed(1)

/** The `Accept-Language` value for a locale, in Chrome's shape. */
export const acceptLanguages = (locale: string): string =>
  languageTags(locale)
    .map((tag, index) => (index === 0 ? tag : `${tag};q=${quality(index)}`))
    .join(',')

/**
 * The one thing a server cannot see and a sign-in page still checks: `window.chrome.app`.
 *
 * Written as source text because it is injected into every frame's main world, ahead of the page's own
 * scripts - a page that reads `chrome.app` during parse has to find it already there. The members are
 * Chromium's, all reporting "not installed", because that is the truth for a browser that ships no
 * installable apps, and a page asking `getIsInstalled()` is asking about exactly that.
 *
 * Runs twice safely: an existing `chrome.app` is left entirely alone, and other `chrome` members
 * (`csi`, `loadTimes`, an extension's own) are never touched.
 */
export const IDENTITY_SCRIPT = `(() => {
  const existing = window.chrome;
  const root = existing && typeof existing === 'object' ? existing : (window.chrome = {});
  if (root.app) return;
  const app = {
    InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
    RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
    getDetails: () => null,
    getIsInstalled: () => false,
    installState: (callback) => {
      if (typeof callback === 'function') callback(app.InstallState.NOT_INSTALLED);
    },
    runningState: () => app.RunningState.CANNOT_RUN
  };
  root.app = app;
})();`

/** What the session says today. Read it from the session and from one probe of a page's `window.chrome`. */
export interface CurrentIdentity {
  /** As the session reports it, not as a page sees it: this is what has to be replaced. */
  readonly userAgent: string
  /** The header as it is sent now; empty when nothing is set and Chromium's default goes out. */
  readonly acceptLanguage: string
  /** Whether a page already finds `window.chrome.app`. */
  readonly hasChromeApp: boolean
  /** The app's own locale, e.g. `zh-CN`. */
  readonly locale: string
}

/** The three places the identity lives. A plan names the ones that differ, so a log can say which. */
export type IdentityAspect = 'userAgent' | 'acceptLanguage' | 'chromeApp'

export interface IdentityPlan {
  /** What the UA must become. */
  readonly userAgent: string
  /** What `Accept-Language` must become. */
  readonly acceptLanguage: string
  /** Whether `IDENTITY_SCRIPT` has to be injected (the page has no `window.chrome.app`). */
  readonly injectScript: boolean
  /** The aspects that differ from what the session has now: the list a settings page shows. */
  readonly changes: readonly IdentityAspect[]
  /** Nothing is left to set: the session already presents the whole set. */
  readonly complete: boolean
}

/**
 * Say what has to change, and to what.
 *
 * The point of listing the changes rather than only the target values is that the three pieces fail one
 * at a time in practice - the UA was reduced and the script was never injected, the script runs and the
 * header was set to the wrong locale - and "which one" is the only useful fact when a login is refused.
 */
export const describeIdentity = (current: CurrentIdentity): IdentityPlan => {
  const userAgent = chromeUserAgent(current.userAgent)
  const acceptLanguage = acceptLanguages(current.locale)
  const injectScript = !current.hasChromeApp

  const changes: IdentityAspect[] = []
  if (loose(userAgent) !== loose(current.userAgent)) changes.push('userAgent')
  if (loose(current.acceptLanguage) !== loose(acceptLanguage)) changes.push('acceptLanguage')
  if (injectScript) changes.push('chromeApp')

  return { userAgent, acceptLanguage, injectScript, changes, complete: changes.length === 0 }
}
