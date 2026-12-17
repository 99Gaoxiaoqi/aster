/**
 * What the probe measured (2026-11-17, Electron 45.3.2, Chromium 156), before this file knew about it:
 *
 *   UA                 laundered to Chrome/156.0.0.0            ✔
 *   Accept-Language    sent as configured                        ✔
 *   window.chrome.app  present                                   ✔
 *   navigator.userAgentData.brands   [{Not:A-Brand,8},{Chromium,156}]   ✘ no "Google Chrome"
 *   sec-ch-ua* headers               absent entirely                    ✘
 *
 * A sign-in page was still refusing the browser with "This browser or app may not be secure" while the three
 * pieces the code set were all in place. The reason is the last two rows: Chromium's client hints describe
 * *Chromium*, and no stock Google Chrome ever reports `Chromium` without also reporting `Google Chrome`.
 * The point of this file's first paragraph is that the values must agree with each other; they did not, and
 * the disagreement was in the half a server reads as headers rather than the half a page reads as objects.
 *
 * So the set is now five pieces, and the two new ones are derived from the same reduced UA rather than
 * written twice: the major version and the platform come from the string that is already being sent, which
 * is the only way the header and the page cannot drift apart.
 */
import { chromeIdentityArguments as chromeIdentityArgs } from '../shared/chrome-identity'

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

/** The platform token client hints report, which is shorter than the UA's: `Windows`, not `Windows NT 10.0`. */
export type HintPlatform = 'Windows' | 'macOS' | 'Linux' | 'Android' | 'iOS'

/**
 * The platform name a Chromium browser puts in `sec-ch-ua-platform` and in `userAgentData.platform`.
 *
 * Derived from the UA's platform group rather than from `process.platform`, because the UA is the thing
 * being sent: a hint that disagrees with the UA is a stronger signal of tampering than either value alone.
 * `Windows NT 10.0; Win64; x64` is `Windows`; an unreadable group is `Windows` only because the two have to
 * agree and the UA's own fallback is Electron's.
 */
export const hintPlatform = (platformGroup: string): HintPlatform => {
  const text = platformGroup.toLowerCase()
  if (text.includes('android')) return 'Android'
  if (text.includes('iphone') || text.includes('ipad') || text.includes('ios')) return 'iOS'
  if (text.includes('mac os') || text.includes('macintosh')) return 'macOS'
  if (text.includes('linux') || text.includes('x11')) return 'Linux'
  return 'Windows'
}

/**
 * Chromium's grease brand, measured from this engine rather than invented: it is what `sec-ch-ua` and
 * `navigator.userAgentData.brands` both carry, and the two disagreeing is a fingerprint of its own.
 *
 * One constant, used by the header and interpolated into the injected script, because the defect this
 * replaces was precisely two places holding the same fact: the header said `Not:A-Brand;v="99"` while the
 * page read `Not:A-Brand 8`.
 */
const GREASE_BRAND = 'Not:A-Brand'
const GREASE_VERSION = '8'

/** The brand list Chrome reports, in Chrome's order: grease, Chromium, then the product name. */
export const brandEntries = (major: string): { brand: string; version: string }[] => [
  { brand: GREASE_BRAND, version: GREASE_VERSION },
  { brand: 'Chromium', version: major },
  { brand: 'Google Chrome', version: major }
]
/** The major version the UA claims, or empty when it cannot be read. */
const majorOf = (userAgent: string): string => CHROME_TOKEN.exec(userAgent)?.[1] ?? ''

/**
 * The client hints stock Google Chrome sends alongside that UA.
 *
 * Why these exist at all: Chromium's own hints name the product "Chromium", and no released Google Chrome
 * reports `Chromium` without also reporting `Google Chrome`. A page - or a sign-in server - that reads the
 * hint and the UA together sees a browser that claims to be Chrome while announcing itself as Chromium.
 *
 * The grease brand (`Not:A-Brand`) is Chromium's, kept in the position Chromium puts it, so the array
 * looks like the one this very engine produced a moment ago. Values are quoted exactly as the header
 * grammar requires - a brand is a quoted string, and `sec-ch-ua-mobile` is `?0` for a desktop UA.
 */
export const clientHintHeaders = (userAgent: string): Record<string, string> => {
  const major = majorOf(userAgent)
  if (major === '') return {}
  const platform = hintPlatform(PLATFORM_TOKEN.exec(userAgent)?.[1] ?? '')
  return {
    'sec-ch-ua': brandEntries(major).map((entry) => `"${entry.brand}";v="${entry.version}"`).join(', '),
    'sec-ch-ua-mobile': '?0',
    'sec-ch-ua-platform': `"${platform}"`
  }
}

/**
 * The brands array `navigator.userAgentData.brands` must report for that UA.
 *
 * Same reasoning as the headers, one surface further in: the page can read this array, so it has to say
 * what the header says. `Not:A-Brand` is left as the engine reports it rather than rewritten, because the
 * grease value is the engine's own and inventing one would be a second claim to keep in step.
 */
export const brandList = (userAgent: string, engineBrands: readonly { brand: string; version: string }[]): { brand: string; version: string }[] => {
  const major = majorOf(userAgent)
  if (major === '') return [...engineBrands]
  const grease = engineBrands.find((entry) => /not.?a.?brand/i.test(entry.brand))
  const chrome = brandEntries(major)
  // The engine's own grease entry, when it has one: its value is a fact, and a second hard-coded one is a
  // second thing to keep in step. Order is Chrome's: grease first, then Chromium, then the product.
  return grease === undefined ? chrome : [grease, ...chrome.slice(1)]
}

/**
 * The tags `navigator.languages` has to report, so it agrees with `Accept-Language`.
 *
 * Kept in module state because the locale is decided once at startup and the frame preload reads it when
 * a tab view is created. The preload itself applies the value in the page's main world.
 */
let reportedLanguages: readonly string[] = []

export const setReportedLanguages = (tags: readonly string[]): void => {
  reportedLanguages = [...tags]
}

/** The language tags the next frame preload should report. */
export const reportedLanguageTags = (): string[] => [...reportedLanguages]

/** The additionalArguments list for a tab view's frame preloads. */
export const chromeIdentityArguments = (): string[] => chromeIdentityArgs(reportedLanguageTags())


/**
 * Whether the engine already presents itself as Chrome, in which case none of the laundering below applies.
 *
 * Measured, and the reason this exists: on a build that generates the identity in C++, calling
 * `setUserAgent` takes the client hints away again - the very defect the script-level code spends its time
 * putting back. So the app asks the engine what it says about itself and stays out of the way when the answer
 * is already Chrome. Stock Electron names `Electron/` and the app in its UA, which is how this tells them
 * apart without knowing which vendor built the binary.
 */
export const presentsAsChrome = (userAgent: string): boolean =>
  userAgent !== '' && !/Electron\//i.test(userAgent) && !/\bAster\//i.test(userAgent)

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
  /** Whether client hints already name the Chrome brand. Unset means "assume not", which is the safe side. */
  readonly namesChromeBrand?: boolean
}

/** The places the identity lives. A plan names the ones that differ, so a log can say which. */
export type IdentityAspect = 'userAgent' | 'acceptLanguage' | 'chromeApp' | 'clientHints'

export interface IdentityPlan {
  /** What the UA must become. */
  readonly userAgent: string
  /** What `Accept-Language` must become. */
  readonly acceptLanguage: string
  /** The headers that must accompany every request. */
  readonly clientHints: Record<string, string>
  /** Whether the page is missing the Chrome-only members or brand list. */
  readonly injectScript: boolean
  /** The aspects that differ from what the session has now: the list a settings page shows. */
  readonly changes: readonly IdentityAspect[]
  /** Nothing is left to set: the session already presents the whole set. */
  readonly complete: boolean
}

/**
 * Say what has to change, and to what.
 *
 * The point of listing the changes rather than only the target values is that the pieces fail one at a
 * time in practice - the UA was reduced and the script was never injected, the script runs and the header
 * was set to the wrong locale, all five are right and the brands still say Chromium - and "which one" is
 * the only useful fact when a login is refused.
 */
export const describeIdentity = (current: CurrentIdentity): IdentityPlan => {
  const userAgent = chromeUserAgent(current.userAgent)
  const acceptLanguage = acceptLanguages(current.locale)
  const clientHints = clientHintHeaders(userAgent)
  const namesChromeBrand = current.namesChromeBrand === true
  const injectScript = !current.hasChromeApp || !namesChromeBrand

  const changes: IdentityAspect[] = []
  if (loose(userAgent) !== loose(current.userAgent)) changes.push('userAgent')
  if (loose(current.acceptLanguage) !== loose(acceptLanguage)) changes.push('acceptLanguage')
  if (!namesChromeBrand) changes.push('clientHints')
  if (!current.hasChromeApp) changes.push('chromeApp')

  return { userAgent, acceptLanguage, clientHints, injectScript, changes, complete: changes.length === 0 }
}
