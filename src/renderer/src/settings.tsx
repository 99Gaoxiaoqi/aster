import { useEffect, useState } from 'react'
import { useShell } from './store'
import { setLanguageSetting, useTranslate } from './use-i18n'
import { applyAppearance, THEME_ENABLED } from './apply-appearance'
import { useMotionLive } from './motion-live'
import { AdblockSettings } from './adblock-settings'
import { ExtensionsSettings } from './extensions-settings'
import { BehaviourSettings } from './behaviour-settings'
import { SelectionSettings } from './selection-settings'
import { ClearDataSettings } from './clear-data-settings'
import { ImportSettings } from './import-settings'
import { KeybindingSettings } from './keybinding-settings'
import { DefaultBrowserSettings } from './default-browser-settings'
import { UpdateSettings } from './update-settings'
import { McpSettings } from './mcp-settings'
import { AgentModelsSettingsView } from './agent-models-settings'
import { PermissionsView } from './permissions-view'
import { ProfilesSettings } from './profiles-settings'
import { RemoteSettings } from './remote-settings'
import { ProviderSettings } from './provider-settings'
import { SkillsView } from './skills-view'
import { ScheduleView } from './schedule-view'
import { readableError } from './surface-error'
import type { AppearanceSettings, ThemeColor } from '../../shared/types'

/** Whether the operating system is in dark mode right now. */
const prefersDark = (): boolean => window.matchMedia('(prefers-color-scheme: dark)').matches

/**
 * The five preferences this surface owns, and nothing else.
 *
 * It renders inside the shell rather than its own BrowserWindow: a second window would need its own
 * bounds, its own close path and its own position memory, and none of that is what "settings" means
 * here yet. `settings:open` is in `RENDERER_ONLY` for the same reason.
 *
 * Every write goes straight to the store and the store answers with what it actually kept, so the
 * fields show the saved value, not the typed one. A field that silently keeps a value the store
 * refused is the failure this shape exists to prevent - the same reason `setAppearance` returns the
 * sanitised result instead of void.
 *
 * The font size is a list of presets rather than a range input on purpose. A range needs a minimum and
 * a maximum, and those live in the store (which clamps); a renderer copy of them would be a second
 * source for one number, and the day they disagree the slider offers a value that is corrected on save
 * without saying so. Presets inside the offered range cannot drift, and the store still clamps anything
 * a hand-edited file contains.
 */

/** Percentages within the range the store accepts; picking one cannot produce an out-of-range value. */
const SCALE_OPTIONS = [80, 90, 100, 110, 120, 130, 140]

const THEME_OPTIONS: Array<{ value: AppearanceSettings['theme']; label: string }> = [
  { value: 'system', label: 'theme.system' },
  { value: 'light', label: 'theme.light' },
  { value: 'dark', label: 'theme.dark' }
]

/**
 * The accent families, in the order the stylesheet's own comment lists them. Labels are catalog keys
 * written out rather than built from the shared id list, because the key gate scans for literal
 * `t('...')` calls and a computed key is invisible to it.
 */
const THEME_COLOR_OPTIONS: Array<{ value: ThemeColor; label: string }> = [
  { value: 'sky', label: 'themeColor.sky' },
  { value: 'lavender', label: 'themeColor.lavender' },
  { value: 'mint', label: 'themeColor.mint' }
]

/**
 * The interface language, placed under the theme because the two are the same kind of setting: what the surface
 * looks like to this person. The store keeps `language` top-level (it is not one behaviour switch among many),
 * but a control's position is about where a person looks for it, not about where the value is stored.
 *
 * The two language names are identical in both catalogs on purpose: someone looking for English should not
 * have to recognise the word for it in a language they cannot read.
 */
const LANGUAGE_OPTIONS: ReadonlyArray<{ value: 'system' | 'zh-CN' | 'en'; label: string }> = [
  { value: 'system', label: 'language.system' },
  { value: 'zh-CN', label: 'language.zh' },
  { value: 'en', label: 'language.en' }
]

/**
 * A stored value that matches no option would leave the select showing its first entry while the app runs on
 * something else - the control and the state disagreeing with no sign. Resolving here means the visible entry
 * is always what is in effect.
 */
const resolveLanguageOption = (stored: string): 'system' | 'zh-CN' | 'en' =>
  stored === 'zh-CN' || stored === 'en' ? stored : 'system'

export function AppearanceSettingsView() {
  const t = useTranslate()
  const open = useShell((state) => state.settingsOpen)
  const setSettingsOpen = useShell((state) => state.setSettingsOpen)
  /** Lists in this dialog animate rows added after it opened, not the rows it opened with. */
  const motionLive = useMotionLive()
  const [values, setValues] = useState<AppearanceSettings | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [savedAt, setSavedAt] = useState(0)
  /**
   * The two address fields are edited locally and committed on blur or Enter. Writing on every
   * keystroke would rewrite the settings file once per character - and if a write failed mid-word the
   * field would reset under the cursor. The store still owns the value; this is only the text that is
   * on its way there.
   */
  const [draft, setDraft] = useState<{ newTabUrl: string; homepageUrl: string } | null>(null)
  const [language, setLanguageValue] = useState<'system' | 'zh-CN' | 'en'>('system')

  useEffect(() => {
    if (!open) return
    let cancelled = false
    void (async () => {
      try {
        // The main process answers null when its store has not been constructed yet (it is created
        // during bootstrap). Treated as "not ready" rather than an error to swallow: a form that sits
        // on "loading" forever is the version of this that nobody can diagnose from the screen.
        const read: AppearanceSettings | null = await window.aster.settings.read()
        if (read === null) {
          if (!cancelled) setError(t('settings.notReady'))
          return
        }
        if (!cancelled) {
          applyAppearance(read, document.documentElement, prefersDark())
          setValues(read)
          setDraft({ newTabUrl: read.newTabUrl, homepageUrl: read.homepageUrl })
          setError(null)
          // The language lives top-level, so it is not in `read`. One extra read keeps the picker showing
          // what is in effect instead of guessing a default.
          const publicSettings = await window.aster.settings.get()
          if (!cancelled) setLanguageValue(resolveLanguageOption(publicSettings.language))
        }
      } catch (failure) {
        // Not fatal: the defaults are already in `values`, so the surface stays usable. Saying so is
        // the point - a blank form with no message reads as "there are no settings".
        if (!cancelled) setError(t('settings.readFailed', { detail: readableError(failure) }))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [open])

  if (!open) return null

  // Nothing is guessed before the store answers: an empty form with real-looking defaults is a form
  // that shows five values the app does not have.
  if (values === null) {
    return (
      <div className="overlay" role="presentation">
        <div aria-label={t('settings.title')} aria-modal="true" className="dialog" role="dialog">
          <h2>{t('settings.title')}</h2>
          <p className="hint">{error ?? t('settings.reading')}</p>
          <div className="dialog-actions">
            <button className="ghost" onClick={() => setSettingsOpen(false)} type="button">{t('settings.close')}</button>
          </div>
        </div>
      </div>
    )
  }

  /**
   * Writes one key and adopts whatever comes back. Only the changed key is sent: sending the whole
   * object would overwrite a value another surface changed while this dialog was open.
   */
  const write = async (patch: Partial<AppearanceSettings>) => {
    setValues((current) => (current === null ? current : { ...current, ...patch }))
    try {
      const stored: AppearanceSettings | null = await window.aster.settings.write(patch)
      if (stored === null) {
        setError(t('settings.notReady'))
        return
      }
      applyAppearance(stored, document.documentElement, prefersDark())
      setValues(stored)
      setDraft({ newTabUrl: stored.newTabUrl, homepageUrl: stored.homepageUrl })
      setError(null)
      setSavedAt(Date.now())
    } catch (failure) {
      setError(t('settings.saveFailed', { detail: readableError(failure) }))
      try {
        const reread: AppearanceSettings | null = await window.aster.settings.read()
        if (reread === null) return
        setValues(reread)
        setDraft({ newTabUrl: reread.newTabUrl, homepageUrl: reread.homepageUrl })
      } catch {
        // If even re-reading fails there is nothing honest left to show, so the message stays and the
        // optimistic value remains - the user can see it was not confirmed.
      }
    }
  }

  const close = () => setSettingsOpen(false)

  /**
   * Writing the language is not an optimistic update: the store answers with the value it actually wrote, and
   * that answer is what both the select and the running interface adopt. Falling back silently (an
   * unrecognised code becomes `system`) would otherwise look like a switch that does nothing.
   */
  const chooseLanguage = async (next: 'system' | 'zh-CN' | 'en') => {
    try {
      const written = await window.aster.language.set(next)
      const applied = resolveLanguageOption(written)
      setLanguageValue(applied)
      setLanguageSetting(applied)
      setError(null)
      setSavedAt(Date.now())
    } catch (failure) {
      setError(t('settings.saveFailed', { detail: readableError(failure) }))
    }
  }

  return (
    <div className="overlay" role="presentation" onMouseDown={(event) => event.target === event.currentTarget && close()}>
      <div
        aria-label={t('settings.title')}
        aria-modal="true"
        className={`dialog${motionLive ? ' motion-live' : ''}`}
        onKeyDown={(event) => {
          // Every other dialog in the window closes on Esc; a modal that cannot be dismissed from the
          // keyboard is the one place that rule was missing. Inner editors stop the event, so Esc
          // first cancels the thing being edited and only then closes the page.
          if (event.key !== 'Escape') return
          event.preventDefault()
          event.stopPropagation()
          close()
        }}
        role="dialog"
      >        <h2>{t('settings.title')}</h2>

        {/* First, because nothing else on this page matters until the agent has a model. */}
        <ProviderSettings />

        {/* Which model the jobs that are not the visible conversation use; defaults follow it. */}
        <AgentModelsSettingsView />

        <div>
          {/*
            The theme row is absent, not disabled, while THEME_ENABLED is false: there is no
            [data-theme=...] rule in the stylesheet yet, so a control here would save a value and
            change nothing. A disabled control still says "this exists and is off"; the honest version
            of "not built yet" is that it is not on the page.
          */}
          {THEME_ENABLED ? (
          <label className="field">
            <span>{t('settings.theme')}</span>
            <select value={values.theme} onChange={(event) => void write({ theme: event.target.value as AppearanceSettings['theme'] })}>
              {THEME_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{t(option.label)}</option>
              ))}
            </select>
            <small>{t('settings.themeHint')}</small>
          </label>
          ) : null}

          <label className="field">
            <span>{t('settings.themeColor')}</span>
            <select
              aria-label={t('settings.themeColor')}
              onChange={(event) => void write({ themeColor: event.target.value as ThemeColor })}
              value={values.themeColor}
            >
              {THEME_COLOR_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>{t(option.label)}</option>
              ))}
            </select>
            <small>{t('settings.themeColorHint')}</small>
          </label>

          <label className="field">
            <span>{t('settings.language')}</span>
            <select
              aria-label={t('settings.language')}
              onChange={(event) => void chooseLanguage(resolveLanguageOption(event.target.value))}
              value={language}
            >
              {LANGUAGE_OPTIONS.map((option) => (
                <option key={option.value} value={option.value}>
                  {t(option.label)}
                </option>
              ))}
            </select>
            <small>{t('settings.languageHint')}</small>
          </label>

          <label className="field">
            <span>{t('settings.fontScale')}</span>
            <select
              aria-label={t('settings.fontScale')}
              onChange={(event) => void write({ fontScale: Number(event.target.value) / 100 })}
              value={String(Math.round(values.fontScale * 100))}
            >
              {SCALE_OPTIONS.map((percent) => (
                <option key={percent} value={String(percent)}>{percent}%</option>
              ))}
            </select>
            <small>{t('settings.fontScaleHint')}</small>
          </label>

          <label className="field">
            <span>{t('settings.newTab')}</span>
            <input
              aria-label={t('settings.newTab')}
              onBlur={() => draft && draft.newTabUrl !== values.newTabUrl && void write({ newTabUrl: draft.newTabUrl })}
              onChange={(event) => setDraft({ newTabUrl: event.target.value, homepageUrl: draft?.homepageUrl ?? values.homepageUrl })}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur()
              }}
              placeholder={t('settings.newTabPlaceholder')}
              spellCheck={false}
              type="text"
              value={draft?.newTabUrl ?? values.newTabUrl}
            />
            <small>{t('settings.newTabHint')}</small>
          </label>

          <label className="field">
            <span>{t('settings.homepage')}</span>
            <input
              aria-label={t('settings.homepage')}
              onBlur={() => draft && draft.homepageUrl !== values.homepageUrl && void write({ homepageUrl: draft.homepageUrl })}
              onChange={(event) => setDraft({ newTabUrl: draft?.newTabUrl ?? values.newTabUrl, homepageUrl: event.target.value })}
              onKeyDown={(event) => {
                if (event.key === 'Enter') event.currentTarget.blur()
              }}
              placeholder={t('settings.homepagePlaceholder')}
              spellCheck={false}
              type="text"
              value={draft?.homepageUrl ?? values.homepageUrl}
            />
          </label>

          {/*
            A two-option select rather than a checkbox: `.field input` styles every input as a 37px
            full-width control, so a checkbox inside `.field` renders as a stretched box. Reusing the
            select keeps this surface to classes that already exist, instead of asking the stylesheet's
            owner for one more rule.
          */}
          <label className="field">
            <span>{t('settings.agentPanel')}</span>
            <select
              aria-label={t('settings.agentPanelLabel')}
              onChange={(event) => void write({ agentPanelOpen: event.target.value === 'open' })}
              value={values.agentPanelOpen ? 'open' : 'closed'}
            >
              <option value="open">{t('settings.agentOpen')}</option>
              <option value="closed">{t('settings.agentClosed')}</option>
            </select>
          </label>
        </div>

        {/*
          The ad-blocker's own block, mounted here rather than inside this component's state: its bridge is a
          separate one (adblock:*), and this surface's five preferences have nothing to do with it. Owning the
          mount point while somebody else owns the block keeps both files editable without a merge.
        */}
        <BehaviourSettings />

        {/* Profiles: the sessions sign-ins and lists live in. Next to the permission list because
            both answer "who may see this", one for sites and one for browsing data. */}
        <ProfilesSettings />

        {/*
          Remote access sits under the Profiles list because it is a decision about who may see which
          Profile. The block owns its own state (remote:*) and its own lifecycle; mounting it here
          keeps "which Profile is exposed" one screen away from "which Profiles exist".
        */}
        <RemoteSettings />

        <SelectionSettings />

        <AdblockSettings />

        {/* Extensions: their own block for the same reason the ad-blocker has one - the list and its
            install paths are a separate conversation from the five appearance preferences above. */}
        <ExtensionsSettings />

        {/*
          The remembered site permissions. Mounted here rather than on a page of its own: a permission is
          something you look up after a site behaves unexpectedly, and "settings" is where people look for
          that. The component reads `window.aster.permission` and renders its own empty state, so an empty
          list says "nothing remembered yet" instead of leaving a blank block.
        */}
        <PermissionsView />

        {/*
          Skills are edited here rather than on a page of their own for now: there is one list, it is short,
          and a page would need a route, a back path and a place in the sidebar - three decisions nobody has
          made yet. When that page exists this section moves, and the render-once gate will still hold it to
          one mount.
        */}
        <SkillsView />

        {/*
          Scheduled tasks sit next to skills because they are the same idea one step further: a skill
          is something the agent does when asked, and a scheduled task is that thing happening on its
          own. Keeping them apart would put "what can be replayed" and "what replays itself" in two
          different places.
        */}
        <ScheduleView />

        <McpSettings />

        <KeybindingSettings />

        <DefaultBrowserSettings />

        <UpdateSettings />

        <ImportSettings />
        <ClearDataSettings />

        {error ? <p className="chat-error" role="alert">{error}</p> : null}
        {!error && savedAt > 0 ? <p className="hint">{t('settings.saved')}</p> : null}

        <div className="dialog-actions">
          <button className="primary" onClick={close} type="button">{t('settings.done')}</button>
        </div>
      </div>
    </div>
  )
}
