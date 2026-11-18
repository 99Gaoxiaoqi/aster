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
 * The one thing a server cannot see and a sign-in page still checks: `window.chrome.app`.
 *
 * Written as source text because it is injected into every frame's main world, ahead of the page's own
 * scripts - a page that reads `chrome.app` during parse has to find it already there. The members are
 * Chromium's, all reporting "not installed", because that is the truth for a browser that ships no
 * installable apps, and a page asking `getIsInstalled()` is asking about exactly that.
 *
 * Runs twice safely: an existing `chrome.app` is left entirely alone, and other `chrome` members
 * (`csi`, `loadTimes`, an extension's own) are never touched.
 *
 * The brands patch is here for the same reason as `chrome.app` - it is a page-side value that has to be in
 * place before the page reads it - and it edits the array in place through the existing getter, so a page
 * that captured `navigator.userAgentData` earlier still sees the corrected list.
 */
/**
 * The values a page can read that the session cannot set: `window.chrome.app` and `userAgentData.brands`.
 *
 * Written as source text because it is injected into every frame's main world, ahead of the page's own
 * scripts - a page that reads these during parse has to find them already there.
 *
 * Two measured facts shaped this, both from probing a live window instead of reasoning about one:
 *
 *   `navigator.userAgentData` returns a NEW OBJECT on every access, so patching the instance that was read
 *   changes nothing at all - the next read gets a fresh one. The getter lives on `NavigatorUAData.prototype`
 *   and that is what has to be replaced. (The first version of this script did patch the instance; it ran
 *   without an error, changed nothing, and the probe still showed a Chromium-only brand list.)
 *
 *   `userAgentData` does not exist in insecure contexts, so the script may run on a page where there is
 *   nothing to patch. That is not an error: it is a page with no fingerprint to fix.
 *
 * Runs twice safely: the app injects it on both `did-navigate` and `dom-ready` (the navigator is populated
 * only by the second), and an engine `brands` that already names Google Chrome is left alone. Other
 * `chrome` members (`csi`, `loadTimes`, an extension's own) are never touched.
 */
/**
 * The tags `navigator.languages` has to report, so it agrees with `Accept-Language`.
 *
 * Measured on this machine: the engine reports `["zh-CN","zh-Hans-CN"]` while the header goes out as
 * `zh-CN,zh;q=0.9,en;q=0.8`. A real Chrome on a zh-CN Windows reports `["zh-CN","zh"]`, so both the extra
 * tag and the disagreement are tells - the same shape as the brand list, one array further in.
 *
 * Module state rather than a parameter: the injection happens in `browser-manager` on every navigation, and
 * the locale is decided once in `index.ts`. Passing it through two layers would make the caller responsible
 * for remembering it on each call.
 */
let reportedLanguages: readonly string[] = []

export const setReportedLanguages = (tags: readonly string[]): void => {
  reportedLanguages = [...tags]
}

export const identitySource = (): string => identityScriptFor(reportedLanguages)

const identityScriptFor = (languages: readonly string[]): string => `(() => {
  const root = window.chrome && typeof window.chrome === 'object' ? window.chrome : (window.chrome = {});
  if (!root.app) {
    const member = {
      InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' },
      RunningState: { CANNOT_RUN: 'cannot_run', READY_TO_RUN: 'ready_to_run', RUNNING: 'running' },
      getDetails: () => null,
      getIsInstalled: () => false,
      installState: (callback) => {
        if (typeof callback === 'function') callback(member.InstallState.NOT_INSTALLED);
      },
      runningState: () => member.RunningState.CANNOT_RUN
    };
    root.app = member;
  }
  const patchBrands = () => {
  try {
    const probe = navigator.userAgentData;
    if (!probe) return;
    const proto = Object.getPrototypeOf(probe);
    const engineGetter = Object.getOwnPropertyDescriptor(proto, 'brands');
    if (!engineGetter || typeof engineGetter.get !== 'function') return;
    if (engineGetter.get.__asterPatched) return;
    const major = (String(navigator.userAgent).match(/Chrome\\/(\\d{1,4})/) || [])[1];
    if (!major) return;
    // One list, built the way the header builds it: the engine's grease entry first (its value is a fact),
    // then Chromium, then the product name. The header and this array disagreeing is its own fingerprint -
    // it was measured: sec-ch-ua said Not:A-Brand;v="99" while this array said 8.
    const greaseOf = (list) => {
      const found = (list || []).find((entry) => /not.?a.?brand/i.test(String(entry && entry.brand)));
      return found ? { brand: String(found.brand), version: String(found.version) } : { brand: '${GREASE_BRAND}', version: '${GREASE_VERSION}' };
    };
    const brandsFor = (list) => {
      const engine = list || [];
      if (engine.some((entry) => /google chrome/i.test(String(entry && entry.brand)))) return engine;
      return [greaseOf(engine), { brand: 'Chromium', version: major }, { brand: 'Google Chrome', version: major }];
    };
    const patched = function () {
      return brandsFor(engineGetter.get.call(this));
    };
    patched.__asterPatched = true;
    Object.defineProperty(proto, 'brands', { configurable: true, get: patched });
    // getHighEntropyValues is the surface a sign-in page actually asks: it returns the brands again, a
    // full-version list, and uaFullVersion. Left alone it answered with Chromium alone and a four-part
    // version no released Chrome reports for that brand - the same claim as the header, contradicted.
    const engineHev = proto.getHighEntropyValues;
    if (typeof engineHev === 'function' && !engineHev.__asterPatched) {
      const patchedHev = function (hints) {
        return engineHev.call(this, hints).then((values) => {
          if (!values || typeof values !== 'object') return values;
          const engine = values.brands || (engineGetter.get.call(this) || []);
          const brandList = brandsFor(engine);
          const full = String(values.uaFullVersion || '');
          const result = Object.assign({}, values, { brands: brandList });
          if (full) {
            const grease = greaseOf(Array.isArray(values.fullVersionList) ? values.fullVersionList : engine);
            result.uaFullVersion = full;
            result.fullVersionList = [
              { brand: grease.brand, version: /\./.test(grease.version) ? grease.version : grease.version + '.0.0.0' },
              { brand: 'Chromium', version: full },
              { brand: 'Google Chrome', version: full }
            ];
          }
          return result;
        });
      };
      patchedHev.__asterPatched = true;
      Object.defineProperty(proto, 'getHighEntropyValues', {
        configurable: true,
        writable: true,
        value: patchedHev
      });
    }
  } catch (error) {
    void error;
  }
  };
  patchBrands();
  try {
    const tags = ${JSON.stringify(languages)};
    if (tags.length > 0) {
      const same = navigator.languages.length === tags.length && tags.every((tag, index) => navigator.languages[index] === tag);
      if (!same) {
        Object.defineProperty(Navigator.prototype, 'languages', { configurable: true, get: () => tags.slice() });
        Object.defineProperty(Navigator.prototype, 'language', { configurable: true, get: () => tags[0] });
      }
    }
  } catch (error) {
    void error;
  }
})()`;

/** The script without a language list: the chrome and brands half, for callers that cannot know the locale. */
export const IDENTITY_SCRIPT = identityScriptFor([])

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
  /** Whether `IDENTITY_SCRIPT` has to be injected (the page has no `window.chrome.app`, or no Chrome brand). */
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
