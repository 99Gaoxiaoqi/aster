import type { AppearanceSettings } from '../../shared/types'

/**
 * Where an appearance value has to land for it to be visible.
 *
 * The store keeps preferences; this is the only place that turns them into something the page can
 * see. It is separate from the settings dialog on purpose: the panel edits values, and these values
 * must also apply on startup, before the dialog has ever been opened.
 *
 * ## Why an attribute and a custom property, rather than setting colours here
 *
 * A theme is not a colour list in this app - it is which rules are in force. Writing colours from
 * JavaScript would put a second copy of the palette outside `styles.css`, and the first time the two
 * disagree nobody would know which one painted the screen. So this file names one attribute and one
 * number, and the stylesheet decides what they mean.
 */

/** Set on `<html>`; the stylesheet keys its alternate themes off this attribute. */
export const THEME_ATTR = 'data-theme'

/**
 * Set on `<html>`; assistive technology and `:lang()` read the language the window is drawn in.
 *
 * The attribute sits beside the theme because both answer "what does this window look like to the
 * person using it" and both must be in force on startup, before the settings dialog has ever been
 * opened - a stored Chinese interface that reloads with `lang="en"` is read aloud in the wrong voice.
 */
export const LANG_ATTR = 'lang'

/**
 * The BCP 47 tag written on `<html>` for the language the window is actually drawn in.
 *
 * The resolved interface language is already one of these tags, so the mapping is the identity today;
 * it is written down once here so a later third language cannot land as a bare `zh` in one place and
 * `zh-CN` in another.
 */
export const documentLanguage = (language: 'zh-CN' | 'en'): string => (language === 'zh-CN' ? 'zh-CN' : 'en')

/** Writes the interface language onto the root element. */
export const applyDocumentLanguage = (
  language: 'zh-CN' | 'en',
  root: Pick<AppearanceRoot, 'setAttribute'>
): void => {
  root.setAttribute(LANG_ATTR, documentLanguage(language))
}

/**
 * Set on `<html>` next to `data-theme`; the stylesheet keys the accent families off this one.
 *
 * Two attributes rather than one composite value (`light-lavender`): light/dark is a mode and the accent
 * family is a colour, and a single value would make every new colour multiply the number of rules a mode
 * has to answer for. The stylesheet composes them with one selector per pair, which is the only place
 * the two decisions meet.
 */
export const THEME_COLOR_ATTR = 'data-theme-color'

/**
 * Whether a theme other than the stylesheet's own is offered.
 *
 * False, and it must stay false until `styles.css` contains `[data-theme=...]` rules. Writing the
 * attribute without them changes nothing on screen while the settings page reports "saved" - a switch
 * that lies is worse than no switch. `tests/appearance-wiring.test.ts` keeps this constant and the
 * stylesheet in agreement in both directions: turning it on without the rules fails, and adding the
 * rules without turning it on fails too, so the pair cannot drift apart quietly.
 */
export const THEME_ENABLED = true

/** The multiplier the stylesheet applies to its base font size. */
export const FONT_SCALE_VAR = '--font-scale'

/** The narrow surface this file needs from a root element, so a test can pass a plain object. */
export interface AppearanceRoot {
  setAttribute(name: string, value: string): void
  removeAttribute(name: string): void
  style: { setProperty(name: string, value: string): void; removeProperty(name: string): void }
}

/**
 * Applies a theme and a font scale.
 *
 * `system` is written as the attribute value rather than resolved here: resolving it would mean
 * reading `prefers-color-scheme` in JavaScript and re-applying on every change, which duplicates what
 * a media query already does. The stylesheet gets `data-theme="system"` and decides.
 *
 * The scale is applied as a number with no unit, because it multiplies: a unit here would make the
 * stylesheet divide to recover the ratio.
 */
/**
 * The theme that actually gets painted.
 *
 * `system` is resolved here rather than in a media query, and the reason is drift: a duplicated
 * `@media (prefers-color-scheme: dark)` block would be a second copy of every dark value, and the
 * first time the two copies disagree one of them is silently wrong. One palette, one lookup.
 */
export const resolveTheme = (theme: AppearanceSettings['theme'], prefersDark: boolean): 'light' | 'dark' => {
  if (theme === 'light' || theme === 'dark') return theme
  return prefersDark ? 'dark' : 'light'
}

/** The slice of `MediaQueryList` this file uses, so a test can drive a change without a browser. */
export interface SystemThemeMedia {
  readonly matches: boolean
  addEventListener(type: 'change', listener: (event: { matches: boolean }) => void): void
  removeEventListener(type: 'change', listener: (event: { matches: boolean }) => void): void
}

/**
 * Re-applies the appearance when the OS flips between light and dark.
 *
 * Separate from `applyAppearance` because the two have different lifetimes: applying happens once at
 * startup and again on every settings write, while the listener lives for the window. Returning the
 * unsubscribe keeps the effect that owns it responsible for removing it - a `system` choice that keeps
 * listening after its component unmounts writes an attribute nobody is showing any more.
 */
export const watchSystemTheme = (
  media: SystemThemeMedia,
  onChange: (prefersDark: boolean) => void
): (() => void) => {
  const listener = (event: { matches: boolean }): void => onChange(event.matches)
  media.addEventListener('change', listener)
  return () => media.removeEventListener('change', listener)
}

/**
 * Set on `<html>` while a theme or accent colour is being swapped.
 *
 * The stylesheet uses it to stop every transition for the two frames it takes the new palette to
 * paint. Without it, the global control transitions would turn a whole-surface switch into a
 * 150ms cross-fade: a theme is not a state change inside one component, and the one thing every
 * theme change must be is immediate. Removed by the scheduler the caller passes, which is a test's
 * seam as well as a browser's two animation frames.
 */
export const THEME_SWITCH_ATTR = 'data-theme-switching'

/** Runs a callback after the browser has had the chance to paint. Injected so tests can drive it. */
export type AfterPaint = (run: () => void) => void

/**
 * Two frames, not one: the first frame batches the attribute writes, the second paints them. A
 * single frame can be coalesced with the attribute change itself, which would remove the guard
 * before the new palette was ever seen.
 */
export const afterPaint: AfterPaint = (run) => {
  if (typeof requestAnimationFrame !== 'function') {
    run()
    return
  }
  requestAnimationFrame(() => requestAnimationFrame(run))
}


/**
 * Cross-dissolves a whole-surface change instead of snapping it.
 *
 * A theme or accent swap repaints every surface at once; the View Transitions API is the one
 * mechanism that blends the old painting into the new one without a global transition class (which
 * would slow every later hover) and without per-control rules. `system` startup and settings reads
 * keep their immediate swap - only an explicit user change dissolves. Browsers without the API and
 * users who ask for reduced motion get the immediate swap; the attribute guard above stays in both
 * paths, so nothing here depends on the blend having happened.
 */
export const withViewTransition = (run: () => void): void => {
  const doc = document as Document & { startViewTransition?: (update: () => void) => unknown }
  if (typeof doc.startViewTransition !== 'function' || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    run()
    return
  }
  doc.startViewTransition(run)
}

export const applyAppearance = (
  values: Pick<AppearanceSettings, 'theme' | 'themeColor' | 'fontScale'>,
  root: AppearanceRoot,
  /** Passed in rather than read here: this module has no DOM, so it can be tested without one. */
  prefersDark = false,
  schedule: AfterPaint = afterPaint
): void => {
  // The guard goes on before the values and comes off after they have painted. Writing it around the
  // writes is what makes the swap transition-free even though the palette is expressed as custom
  // properties that every transitioned control depends on.
  root.setAttribute(THEME_SWITCH_ATTR, '')
  if (THEME_ENABLED) root.setAttribute(THEME_ATTR, resolveTheme(values.theme, prefersDark))
  root.setAttribute(THEME_COLOR_ATTR, values.themeColor)
  root.style.setProperty(FONT_SCALE_VAR, String(values.fontScale))
  schedule(() => root.removeAttribute(THEME_SWITCH_ATTR))
}

/** Puts the root back to a documented state. Used when a theme cannot be applied and on teardown. */
export const clearAppearance = (root: AppearanceRoot): void => {
  root.removeAttribute(THEME_SWITCH_ATTR)
  root.removeAttribute(THEME_ATTR)
  root.removeAttribute(THEME_COLOR_ATTR)
  root.removeAttribute(LANG_ATTR)
  root.style.removeProperty(FONT_SCALE_VAR)
}
