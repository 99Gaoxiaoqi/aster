/**
 * Defaults and validation for the two settings blocks that are rules rather than scalars.
 *
 * They live in their own module because `settings-schema.ts` needs them and `settings-store.ts` needs the
 * schema: with both in one file that is a cycle, and a cycle decides which import is `undefined` first.
 * What that costs is not a crash - it is a settings store whose `appearance` block reads as `undefined`,
 * which the suite found as `Cannot read properties of undefined (reading 'theme')` after the schema was
 * wired in. Splitting the module is the fix that cannot come back.
 */
import { THEME_COLORS } from '../shared/types'
import type { AppearanceSettings, BehaviourSettings, ThemeColor } from '../shared/types'

/**
 * The values the settings surface owns. The *shape* is Cindy's (`shared/types.ts`), because the
 * renderer reads it too; the *defaults* and the validation are here, because this is the file that
 * decides what a stored value means. Nothing else in `src/` should carry a second copy of either.
 */
export const APPEARANCE_DEFAULTS: AppearanceSettings = {
  // Light, not `system`, and that is a decision rather than an oversight: a first launch should look like the
  // screenshots and like the thing that was reviewed. The owner asked for it explicitly; `system` stays
  // available as a choice in the settings surface.
  theme: 'light',
  // The palette the stylesheet already carried: choosing a colour family must not repaint an upgrade.
  themeColor: 'sky',
  fontScale: 1,
  newTabUrl: 'aster://newtab',
  homepageUrl: '',
  agentPanelOpen: true
}

/** The range the settings surface is allowed to offer, in one place so the UI and the store agree. */
export const FONT_SCALE_MIN = 0.8
export const FONT_SCALE_MAX = 1.4

const THEMES: readonly AppearanceSettings['theme'][] = ['light', 'dark', 'system']

/** A stored value is kept only when it is one this app understands; anything else is the default. */
const pickTheme = (value: unknown): AppearanceSettings['theme'] =>
  typeof value === 'string' && (THEMES as readonly string[]).includes(value)
    ? (value as AppearanceSettings['theme'])
    : APPEARANCE_DEFAULTS.theme

const pickScale = (value: unknown): number => {
  if (typeof value !== 'number' || !Number.isFinite(value)) return APPEARANCE_DEFAULTS.fontScale
  // Clamped, not rejected: a file that says 2 is a typo with an obvious intent, and refusing it
  // would snap the whole surface back to default. The floor wins when both ends are crossed.
  return Math.min(FONT_SCALE_MAX, Math.max(FONT_SCALE_MIN, value))
}

const asAddress = (value: unknown, fallback: string): string => {
  if (typeof value !== 'string') return fallback
  const trimmed = value.trim()
  // A stored address is used as a URL: refuse anything with a control character, and keep it short
  // enough that it cannot become a novel. This is validation, not sanitising - the browser still
  // decides what a string means when it navigates.
  if (/[\u0000-\u001f]/.test(trimmed)) return fallback
  return trimmed.length > 2048 ? fallback : trimmed
}

/**
 * Every field is validated on the way in, so a hand-edited or half-written settings file degrades to
 * a default per key instead of replacing the whole object - one bad value on disk must not silently
 * reset theme, scale and both addresses.
 */
export const sanitizeAppearance = (raw: unknown): AppearanceSettings => {
  const source = (typeof raw === 'object' && raw !== null ? raw : {}) as Record<string, unknown>
  return {
    theme: pickTheme(source.theme),
    // Unknown values fall back to the stylesheet's own family rather than to a hue the user never picked.
    themeColor:
      typeof source.themeColor === 'string' && (THEME_COLORS as readonly string[]).includes(source.themeColor)
        ? (source.themeColor as ThemeColor)
        : APPEARANCE_DEFAULTS.themeColor,
    fontScale: pickScale(source.fontScale),
    newTabUrl: asAddress(source.newTabUrl, APPEARANCE_DEFAULTS.newTabUrl),
    homepageUrl: asAddress(source.homepageUrl, APPEARANCE_DEFAULTS.homepageUrl),
    agentPanelOpen:
      typeof source.agentPanelOpen === 'boolean' ? source.agentPanelOpen : APPEARANCE_DEFAULTS.agentPanelOpen
  }
}

/**
 * What the browser does, as opposed to how it looks.
 *
 * The tidying rules default to off: they rewrite something the user did not type (a title from a
 * site, a filename from a server), and changing that without being asked is the kind of help
 * people resent. The route table starts empty, which is also what makes "no rules, no change"
 * true rather than promised.
 */
export const BEHAVIOUR_DEFAULTS: BehaviourSettings = {
  // `shared` is today's behaviour: pages live in the default session. `split` puts them in their own
  // persisted partition, which the scheme in `docs/session-partition-plan.md` describes - and which nobody
  // should get without choosing it, because migrating a shared session logs sites out (localStorage and
  // IndexedDB do not move with the cookies).
  sessionLayout: 'shared',
  openLinksInQuickLook: false,
  tidyTabTitles: false,
  tidyDownloadNames: false,
  warnBeforeQuit: true,
  cleanAfterMinutes: 30,
  routes: [],
  newWindowTarget: 'little'
}
