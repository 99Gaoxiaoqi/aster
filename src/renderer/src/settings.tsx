import { flushSync } from 'react-dom'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import type { KeyboardEvent as ReactKeyboardEvent, ReactElement, ReactNode } from 'react'
import { Compass, Clock, Keyboard, Puzzle, Settings2, ShieldCheck, Sparkles, UserRound } from 'lucide-react'
import { useShell } from './store'
import { setLanguageSetting, useLanguage, useTranslate } from './use-i18n'
import { applyAppearance, withViewTransition, THEME_ENABLED } from './apply-appearance'
import { useMotionLive } from './motion-live'
import { nextFocusable } from './focus-modality'
import { useExitWhenClosed } from './use-exit-presence'
import { AdblockSettings } from './adblock-settings'
import { ExtensionsSettings } from './extensions-settings'
import { BehaviourSettings } from './behaviour-settings'
import { LogsSettings } from './logs-settings'
import { ProxySettings } from './proxy-settings'
import { SelectionSettings } from './selection-settings'
import { ClearDataSettings } from './clear-data-settings'
import { ImportSettings } from './import-settings'
import { KeybindingSettings } from './keybinding-settings'
import { DefaultBrowserSettings } from './default-browser-settings'
import { UpdateSettings } from './update-settings'
import { McpSettings } from './mcp-settings'
import { AgentEnginesSettingsView } from './agent-engines-settings'
import { AgentModelsSettingsView } from './agent-models-settings'
import { SearchSettings } from './search-settings'
import { PermissionsView } from './permissions-view'
import { ProfilesSettings } from './profiles-settings'
import { RemoteSettings } from './remote-settings'
import { ProviderSettings } from './provider-settings'
import { ScheduleView } from './schedule-view'
import { RepeatableTasksView } from './repeatable-tasks-view'
import { openSkillsPage } from './open-skills-page'
import { settingsHeadings } from './copy/settings-headings'
import { settingsNavCopy } from './copy/settings-nav'
import { SignInsSettings } from './signins-settings'
import { Toggle, SavedNotice } from './setting-controls'
import { resolveBestSettingsSection, searchSettingsSections, SETTINGS_ROWS } from './settings-sections'
import {
  isEditableTarget,
  isNestedSurface,
  navDigitFromEvent,
  navMove,
  navPlatform,
  reservedNavDigits,
  searchMove,
  SETTINGS_NARROW_QUERY
} from './settings-nav-keyboard'
import { readableError } from './surface-error'
import { pageIsDeviated, resetDefaultsOf } from './settings-reset-model'
import { ResetDefaultButton, SettingsResetProvider, useResetDefaults } from './settings-reset'
import type { KeyResetAction } from './settings-reset'
import type { AppearanceSettings, ThemeColor } from '../../shared/types'
import type { SettingsResetTable } from '../../shared/ipc'
import type { PublicSettings } from './bridge'

/**
 * The settings surface, arranged the way a settings surface is read: a list of sections on the left,
 * one section's controls on the right, and a search over the list.
 *
 * The shape before this was one scroll: eighteen sections stacked in a modal, so "where are the shortcuts"
 * and "where is the font size" were the same question - scroll and look. The sections are now panes,
 * chosen by name, mounted one at a time (which also means a pane's data is read when it is opened,
 * not on every visit to the page), and the search filters the list; when one section matches it is
 * opened directly.
 *
 * It renders inside the shell rather than its own BrowserWindow: a second window would need its own
 * bounds, its own close path and its own position memory, and none of that is what "settings" means
 * here yet. `settings:open` is in `RENDERER_ONLY` for the same reason.
 *
 * Every write goes straight to the store and the store answers with what it actually kept, so the
 * fields show the saved value, not the typed one. A field that silently keeps a value the store
 * refused is the failure this shape exists to prevent - the same reason `setAppearance` returns the
 * sanitised result instead of void.
 */

/** Whether the operating system is in dark mode right now. */
const prefersDark = (): boolean => window.matchMedia('(prefers-color-scheme: dark)').matches

/** The controls a Tab press can land on inside the settings dialog. */
const FOCUSABLE_SELECTOR =
  'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'

/** The focusable controls currently painted in the dialog: the hidden half of the wide/narrow nav pair is skipped. */
const focusableIn = (dialog: HTMLElement): HTMLElement[] =>
  Array.from(dialog.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter(
    (element) =>
      // A roving list keeps its non-current items out of the Tab order with tabindex="-1"; the
      // selector above matches them through `button:not([disabled])`, so the trap has to read it too.
      element.tabIndex >= 0 &&
      element.getClientRects().length > 0 &&
      window.getComputedStyle(element).visibility !== 'hidden'
  )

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

/**
 * One group of settings, drawn as a card whose rows are grouped by whitespace.
 *
 * Settings panes are cards of rows with the control at the right end; the same shape here keeps
 * "which control belongs to which sentence" answerable from position alone. The card is a surface
 * step on the pane, not a border. Each block still owns its own state and its own bridge.
 */
function SettingsCard(props: { children: ReactNode }): ReactElement {
  return <div className="settings-card">{props.children}</div>
}

/**
 * The five preferences this surface owns, and nothing else.
 *
 * The font size is a list of presets rather than a range input on purpose. A range needs a minimum and
 * a maximum, and those live in the store (which clamps); a renderer copy of them would be a second
 * source for one number, and the day they disagree the slider offers a value that is corrected on save
 * without saying so. Presets inside the offered range cannot drift, and the store still clamps anything
 * a hand-edited file contains.
 */
function AppearancePane(): ReactElement {
  const t = useTranslate()
  const uiLanguage = useLanguage()
  const headings = settingsHeadings(uiLanguage)
  const { isDefault, refresh, announce } = useResetDefaults()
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
  }, [t])

  // Nothing is guessed before the store answers: an empty form with real-looking defaults is a form
  // that shows five values the app does not have.
  if (values === null) return <p className="settings-status">{error ?? t('settings.reading')}</p>

  /**
   * Writes one key and adopts whatever comes back. Only the changed key is sent: sending the whole
   * object would overwrite a value another surface changed while this pane was open.
   */
  const write = async (patch: Partial<AppearanceSettings>) => {
    setValues((current) => (current === null ? current : { ...current, ...patch }))
    try {
      const stored: AppearanceSettings | null = await window.aster.settings.write(patch)
      if (stored === null) {
        setError(t('settings.notReady'))
        return
      }
      withViewTransition(() => applyAppearance(stored, document.documentElement, prefersDark()))
      setValues(stored)
      setDraft({ newTabUrl: stored.newTabUrl, homepageUrl: stored.homepageUrl })
      setError(null)
      setSavedAt(Date.now())
      refresh()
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
      refresh()
    } catch (failure) {
      setError(t('settings.saveFailed', { detail: readableError(failure) }))
    }
  }

  /** Resets one appearance/language key through main and adopts every value it returns. */
  const resetKey = async (key: string) => {
    try {
      const result = await window.aster.settings.resetKey(key)
      if (result === null) return
      withViewTransition(() => applyAppearance(result.appearance, document.documentElement, prefersDark()))
      setValues(result.appearance)
      setDraft({ newTabUrl: result.appearance.newTabUrl, homepageUrl: result.appearance.homepageUrl })
      const applied = resolveLanguageOption(result.settings.language)
      setLanguageValue(applied)
      setLanguageSetting(applied)
      setError(null)
      setSavedAt(Date.now())
      announce('settings.resetItemDone')
      refresh()
    } catch (failure) {
      setError(t('settings.saveFailed', { detail: readableError(failure) }))
    }
  }

  return (
    <SettingsCard>
      <h3>{headings.appearance}</h3>
      {/*
        The theme row is absent, not disabled, while THEME_ENABLED is false: there is no
        [data-theme=...] rule in the stylesheet yet, so a control here would save a value and
        change nothing. A disabled control still says "this exists and is off"; the honest version
        of "not built yet" is that it is not on the page.
      */}
      {THEME_ENABLED ? (
      <div className="field">
        <span title={t('settings.themeHint')}>{t('settings.theme')}</span>
        <select aria-label={t('settings.theme')} value={values.theme} onChange={(event) => void write({ theme: event.target.value as AppearanceSettings['theme'] })}>
          {THEME_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>{t(option.label)}</option>
          ))}
        </select>
        {!isDefault('appearance.theme', values.theme) ? (
          <ResetDefaultButton onReset={() => resetKey('appearance.theme')} />
        ) : null}
      </div>
      ) : null}

      <div className="field">
        <span title={t('settings.themeColorHint')}>{t('settings.themeColor')}</span>
        <select
          aria-label={t('settings.themeColor')}
          onChange={(event) => void write({ themeColor: event.target.value as ThemeColor })}
          value={values.themeColor}
        >
          {THEME_COLOR_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>{t(option.label)}</option>
          ))}
        </select>
        {!isDefault('appearance.themeColor', values.themeColor) ? (
          <ResetDefaultButton onReset={() => resetKey('appearance.themeColor')} />
        ) : null}
      </div>

      <div className="field">
        <span title={t('settings.languageHint')}>{t('settings.language')}</span>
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
        {!isDefault('language', language) ? (
          <ResetDefaultButton onReset={() => resetKey('language')} />
        ) : null}
      </div>

      <div className="field">
        <span title={t('settings.fontScaleHint')}>{t('settings.fontScale')}</span>
        <select
          aria-label={t('settings.fontScale')}
          onChange={(event) => void write({ fontScale: Number(event.target.value) / 100 })}
          value={String(Math.round(values.fontScale * 100))}
        >
          {SCALE_OPTIONS.map((percent) => (
            <option key={percent} value={String(percent)}>{percent}%</option>
          ))}
        </select>
        {!isDefault('appearance.fontScale', values.fontScale) ? (
          <ResetDefaultButton onReset={() => resetKey('appearance.fontScale')} />
        ) : null}
      </div>

      <div className="field field-wide">
        <span title={t('settings.newTabHint')}>{t('settings.newTab')}</span>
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
        {!isDefault('appearance.newTabUrl', values.newTabUrl) ? (
          <ResetDefaultButton onReset={() => resetKey('appearance.newTabUrl')} />
        ) : null}
      </div>

      <div className="field field-wide">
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
        {!isDefault('appearance.homepageUrl', values.homepageUrl) ? (
          <ResetDefaultButton onReset={() => resetKey('appearance.homepageUrl')} />
        ) : null}
      </div>

      <div className="field">
        <span title={t('settings.agentPanelHint')}>{t('settings.agentPanel')}</span>
        <Toggle
          checked={values.agentPanelOpen}
          label={t('settings.agentPanelLabel')}
          onChange={(open) => void write({ agentPanelOpen: open })}
        />
        {!isDefault('appearance.agentPanelOpen', values.agentPanelOpen) ? (
          <ResetDefaultButton onReset={() => resetKey('appearance.agentPanelOpen')} />
        ) : null}
      </div>

      {error ? <p className="settings-error" role="alert">{error}</p> : null}
      {!error ? <SavedNotice at={savedAt} text={t('settings.saved')} /> : null}
    </SettingsCard>
  )
}

/**
 * The one way out of settings and into the skills page.
 *
 * A button rather than a second copy of the editor: the page owns the folder, and a dialog that also
 * edits it is the two-live-copies problem this pane was split to end.
 */
function SkillsPageLink(): ReactElement {
  const t = useTranslate()
  const headings = settingsHeadings(useLanguage())
  const setSettingsOpen = useShell((state) => state.setSettingsOpen)
  // Close first, then open: the tab does change either way, but a dialog left standing in front of it
  // reads as "the button did nothing" - which is what sent somebody looking for this fix.
  const open = (): void => {
    setSettingsOpen(false)
    openSkillsPage()
  }
  return (
    <section className="settings-section">
      <h3>{headings.plan}</h3>
      <p className="settings-status">{t('settings.skillsOpenPageHint')}</p>
      <button className="ghost" onClick={open} type="button">
        {t('settings.skillsOpenPage')}
      </button>
    </section>
  )
}

/**
 * The panes, and the words the search looks through.
 *
 * `keywords` holds both languages on purpose: someone who reads English but runs a Chinese interface
 * (or the reverse) should still find "keys" or "快捷键". The label comes from the catalog so a pane
 * cannot be called one thing in the list and another in its header.
 */
const PANES: ReadonlyArray<{
  id: string
  label: string
  /** A catalog key holding the words a search may find, in both languages: one string per language. */
  words: string
  Icon: typeof Settings2
  Pane: () => ReactElement
}> = [
  {
    id: 'general',
    label: 'settings.pane.general',
    Icon: Compass,
    words: 'settings.words.general',
    Pane: () => (
      <>
        <AppearancePane />
        <SettingsCard><DefaultBrowserSettings /></SettingsCard>
        <SettingsCard><UpdateSettings /></SettingsCard>
        <SettingsCard><ImportSettings /></SettingsCard>
      </>
    )
  },
  {
    id: 'browsing',
    label: 'settings.pane.browsing',
    Icon: Settings2,
    words: 'settings.words.browsing',
    Pane: () => (
      <>
        <SettingsCard><BehaviourSettings /></SettingsCard>
        <SettingsCard><LogsSettings /></SettingsCard>
        <SettingsCard><ProxySettings /></SettingsCard>
        <SettingsCard><SelectionSettings /></SettingsCard>
      </>
    )
  },
  {
    id: 'agent',
    label: 'settings.pane.agent',
    Icon: Sparkles,
    words: 'settings.words.agent',
    Pane: () => (
      <>
        <SettingsCard><ProviderSettings /></SettingsCard>
        <SettingsCard><AgentEnginesSettingsView /></SettingsCard>
        <SettingsCard><AgentModelsSettingsView /></SettingsCard>
        <SettingsCard><SearchSettings /></SettingsCard>
        <SettingsCard><McpSettings /></SettingsCard>
      </>
    )
  },
  {
    id: 'profiles',
    label: 'settings.pane.profiles',
    Icon: UserRound,
    words: 'settings.words.profiles',
    Pane: () => (
      <>
        <SettingsCard><ProfilesSettings /></SettingsCard>
        <SettingsCard><RemoteSettings /></SettingsCard>
      </>
    )
  },
  {
    id: 'privacy',
    label: 'settings.pane.privacy',
    Icon: ShieldCheck,
    words: 'settings.words.privacy',
    Pane: () => (
      <>
        <SettingsCard><AdblockSettings /></SettingsCard>
        <SettingsCard><PermissionsView /></SettingsCard>
        <SettingsCard><ClearDataSettings /></SettingsCard>
      </>
    )
  },
  {
    id: 'signins',
    label: 'settings.pane.signins',
    Icon: ShieldCheck,
    words: 'settings.words.signins',
    Pane: () => <SettingsCard><SignInsSettings /></SettingsCard>
  },
  {
    id: 'extensions',
    label: 'settings.pane.extensions',
    Icon: Puzzle,
    words: 'settings.words.extensions',
    Pane: () => (
      <SettingsCard><ExtensionsSettings /></SettingsCard>
    )
  },
  {
    // Skills are a page of their own (`skills-page.tsx`); this pane used to hold the editor as well, and
    // two live copies of the same folder - one in a dialog, one in a tab - is the shape that made people
    // edit the wrong one. What is left is the one thing the page does not cover: what runs by itself.
    id: 'schedule',
    label: 'settings.pane.schedule',
    Icon: Clock,
    words: 'settings.words.schedule',
    Pane: () => (
      <>
        <SettingsCard><ScheduleView /></SettingsCard>
        <SettingsCard><RepeatableTasksView /></SettingsCard>
        <SettingsCard><SkillsPageLink /></SettingsCard>
      </>
    )
  },
  {
    id: 'keys',
    label: 'settings.pane.keys',
    Icon: Keyboard,
    words: 'settings.words.keys',
    Pane: () => (
      <SettingsCard><KeybindingSettings /></SettingsCard>
    )
  }
]

/** The class the search adds to the row it found; the stylesheet draws the wash and the timer removes it. */
const HIGHLIGHT_CLASS = 'settings-row-hit'
/** Longer than the wash animation so the class outlives it instead of cutting the last frames off. */
const HIGHLIGHT_MS = 1800

/** Row-shaped elements inside a pane: the units the search reads and highlights. */
const ROW_SELECTOR =
  '.field, .profiles-row, .adblock-row, .skills-row, .engine-settings-row, .signins-item, .extensions-item, .permissions-item, .adblock-item, .remote-key-row'

const normalizeText = (text: string): string => text.replace(/\s+/g, ' ').trim().toLocaleLowerCase()

/** What a control currently shows: its option text for a select, its value for a text field, its label when checked. */
const controlText = (control: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement): string => {
  if (control instanceof HTMLSelectElement) return control.selectedOptions[0]?.textContent ?? ''
  if (control instanceof HTMLInputElement) {
    if (control.type === 'checkbox' || control.type === 'radio') {
      return control.checked ? (control.getAttribute('aria-label') ?? '') : ''
    }
    return control.value
  }
  return control.value
}

/** A row's visible text plus the current value of every control inside it. */
const rowSearchText = (row: HTMLElement): string => {
  const parts: string[] = [row.textContent ?? '']
  row.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea').forEach((control) => {
    parts.push(controlText(control))
  })
  return normalizeText(parts.join(' '))
}

/** Every row of the pane on screen, with its current control values, for the live half of the index. */
const collectLiveRows = (root: HTMLElement): string[] => {
  const rows: HTMLElement[] = []
  root.querySelectorAll<HTMLElement>(ROW_SELECTOR).forEach((row) => rows.push(row))
  root.querySelectorAll<HTMLElement>('h3, h4, .profiles-title').forEach((row) => rows.push(row))
  return rows.map(rowSearchText)
}

/**
 * The row a search hit names: a field by its label, a heading's card, an aria-labelled section, or a row
 * by its text. Returns null while the pane has not drawn its rows yet, so the caller can wait for the
 * main process's answer instead of settling on whatever happened to be in the first frame.
 */
const findSettingsRow = (root: HTMLElement, label: string | null, query: string): HTMLElement | null => {
  const wantLabel = label === null ? '' : normalizeText(label)
  const wantQuery = normalizeText(query)
  if (wantLabel !== '') {
    const fields = Array.from(root.querySelectorAll<HTMLElement>('.field'))
    const exactField = fields.find((field) => {
      const span = field.querySelector<HTMLElement>(':scope > span')
      const aria = field.querySelector<HTMLElement>('[aria-label]')?.getAttribute('aria-label') ?? ''
      return normalizeText(span?.textContent ?? '') === wantLabel || normalizeText(aria) === wantLabel
    })
    if (exactField !== undefined) return exactField
    const headings = Array.from(root.querySelectorAll<HTMLElement>('h3, h4, .profiles-title'))
    const heading = headings.find((candidate) => normalizeText(candidate.textContent ?? '') === wantLabel)
    if (heading !== undefined) {
      const box = heading.closest<HTMLElement>('.settings-card, section, .field-block, .logs-settings') ?? heading
      // A card can hold a whole list (the shortcuts table is one card two thousand pixels tall):
      // centring that would put its heading above the fold. Fall back to the heading when the box is
      // taller than the pane can show.
      const limit = root.clientHeight > 0 ? root.clientHeight * 0.9 : 400
      return box.getBoundingClientRect().height <= limit ? box : heading
    }
    const labelled = Array.from(root.querySelectorAll<HTMLElement>('[aria-label]')).find(
      (candidate) => normalizeText(candidate.getAttribute('aria-label') ?? '') === wantLabel
    )
    if (labelled !== undefined) return labelled.closest<HTMLElement>('section, .settings-card') ?? labelled
    const rows = Array.from(root.querySelectorAll<HTMLElement>(`${ROW_SELECTOR}, li`))
    const byLabel = rows.find((row) => normalizeText(row.textContent ?? '').includes(wantLabel))
    if (byLabel !== undefined) return byLabel
    const button = Array.from(root.querySelectorAll<HTMLElement>('button, a, label')).find(
      (candidate) => normalizeText(candidate.textContent ?? '') === wantLabel
    )
    if (button !== undefined) return button.closest<HTMLElement>(`${ROW_SELECTOR}, .settings-card, section`) ?? button
  }
  if (wantQuery !== '') {
    const rows = Array.from(root.querySelectorAll<HTMLElement>(`${ROW_SELECTOR}, li`))
    const byQuery = rows.find((row) => rowSearchText(row).includes(wantQuery))
    if (byQuery !== undefined) return byQuery
    const control = Array.from(root.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea')).find(
      (candidate) => normalizeText(controlText(candidate)).includes(wantQuery)
    )
    if (control !== undefined) return control.closest<HTMLElement>(`${ROW_SELECTOR}, .settings-card, section`) ?? control
  }
  return null
}

export function SettingsPage(): ReactElement | null {
  const t = useTranslate()
  const language = useLanguage()
  const open = useShell((state) => state.settingsOpen)
  /** Lists in this dialog animate rows added after it opened, not the rows it opened with. */
  const motionLive = useMotionLive()
  const setSettingsOpen = useShell((state) => state.setSettingsOpen)
  const [pane, setPane] = useState<string>('general')
  const [query, setQuery] = useState('')
  /** A result the person clicked while a search is standing; it outranks the score until the query changes. */
  const [picked, setPicked] = useState<string | null>(null)
  /** Bumped on every result click so clicking the pane that is already open re-runs the jump. */
  const [jumpTick, setJumpTick] = useState(0)
  /** Rows read from the mounted pane, so dynamic rows and current control values are searchable too. */
  const [liveRows, setLiveRows] = useState<ReadonlyMap<string, readonly string[]>>(new Map())
  /** Which edges of the panes box still hide content: drives the top/bottom scroll fades (C2). */
  const [scrollEdges, setScrollEdges] = useState({ top: false, bottom: false })
  /** Reset-to-defaults: the table from main, a fresh store snapshot for deviation, and the header action. */
  const [resetTable, setResetTable] = useState<SettingsResetTable | null>(null)
  const [resetSnapshot, setResetSnapshot] = useState<PublicSettings | null>(null)
  const [resetVersion, setResetVersion] = useState(0)
  const [resetTick, setResetTick] = useState(0)
  const [keyResetAction, setKeyResetAction] = useState<KeyResetAction | null>(null)
  const [announcement, setAnnouncement] = useState<{ seq: number; key: string }>({ seq: 0, key: '' })
  const [headerResetFocused, setHeaderResetFocused] = useState(false)
  /** Digits Ctrl+1..9 already claimed by an action in the shortcut table; the local jump yields them. */
  const [reservedDigits, setReservedDigits] = useState<ReadonlySet<number>>(new Set())
  /** The narrow layout swaps the list for a native select, so the wide-only hint leaves with it. */
  const [narrowNav, setNarrowNav] = useState(
    () => typeof window.matchMedia === 'function' && window.matchMedia(SETTINGS_NARROW_QUERY).matches
  )
  const navListRef = useRef<HTMLDivElement>(null)
  const navItemRefs = useRef(new Map<string, HTMLButtonElement>())
  const searchRef = useRef<HTMLInputElement>(null)
  const navCopy = settingsNavCopy(language)
  const shellSettings = useShell((state) => state.settings)
  const refreshReset = useCallback(() => setResetVersion((version) => version + 1), [])
  const announce = useCallback(
    (key: string) => setAnnouncement((previous) => ({ seq: previous.seq + 1, key })),
    []
  )
  // Another surface (the composer's 「管理引擎…」) can ask for a section. Applied in a layout effect so
  // the dialog's first painted frame is already on that pane, not the one it last showed.
  const consumeSettingsSection = useShell((state) => state.consumeSettingsSection)
  useLayoutEffect(() => {
    if (!open) return
    const section = consumeSettingsSection()
    if (section !== null) setPane(section)
  }, [open, consumeSettingsSection])
  const needle = query.trim()
  const results = searchSettingsSections(
    PANES,
    query,
    (candidate) => `${t(candidate.label)} ${t(candidate.words)}`,
    SETTINGS_ROWS,
    (candidate) => liveRows.get(candidate.id) ?? []
  )
  const current = resolveBestSettingsSection(results, pane, needle === '' ? null : picked)
  const currentHit = results.find((hit) => hit.section.id === current)
  const currentPane = currentHit?.section
  const resetDefaults = useMemo(() => resetDefaultsOf(resetTable), [resetTable])
  const resetContext = useMemo(
    () => ({ defaults: resetDefaults, refresh: refreshReset, registerKeyReset: setKeyResetAction, announce }),
    [resetDefaults, refreshReset, announce]
  )
  // The table and a fresh store snapshot are read when the dialog opens and again after any write
  // that could change a deviation (pane writes bump `resetVersion`, broadcasts replace shellSettings).
  useEffect(() => {
    if (!open) return
    let cancelled = false
    void window.aster.settings
      .resetTable()
      .then((table) => {
        if (!cancelled) setResetTable(table)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [open])
  useEffect(() => {
    if (!open) return
    let cancelled = false
    void window.aster.settings
      .get()
      .then((snapshot) => {
        if (!cancelled) setResetSnapshot(snapshot)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [open, current, resetVersion, shellSettings])
  // Ctrl+1..9 is a dialog-local shortcut, so it only needs the shortcut table while the dialog is
  // open. Re-read on a pane switch so a rebind made in the Keys pane applies as soon as it is left.
  useEffect(() => {
    if (!open) return
    let cancelled = false
    void window.aster.keybindings
      .get()
      .then((state) => {
        if (cancelled) return
        const rows = Array.isArray(state?.table) ? state.table : []
        setReservedDigits(reservedNavDigits(rows, navPlatform()))
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [open, current])
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const media = window.matchMedia(SETTINGS_NARROW_QUERY)
    const update = (): void => setNarrowNav(media.matches)
    update()
    media.addEventListener('change', update)
    return () => media.removeEventListener('change', update)
  }, [])
  const isKeysPane = current === 'keys'
  const pageDeviated = current === null || isKeysPane ? false : pageIsDeviated(resetSnapshot, resetTable, current)
  const headerResetDisabled =
    currentPane === undefined || (isKeysPane ? !(keyResetAction?.enabled ?? false) : !pageDeviated)
  // Native `disabled` removes focus, and C1 asks focus to stay on the button after a page reset.
  // While the focused button is logically disabled it keeps focus with aria-disabled (clicks and
  // keys are ignored, visuals match :disabled); as soon as focus leaves it becomes natively disabled
  // so it drops out of the tab order. Pages with nothing to reset start natively disabled.
  const headerResetNativeDisabled = headerResetDisabled && !headerResetFocused
  const headerResetLabel = isKeysPane ? t('keys.resetAll') : t('settings.resetPage')
  const runHeaderReset = async (): Promise<void> => {
    if (currentPane === undefined || current === null || headerResetDisabled) return
    if (isKeysPane) {
      await keyResetAction?.run()
      return
    }
    try {
      const result = await window.aster.settings.resetPage(current)
      if (result === null) return
      setResetSnapshot(result.settings)
      // Remount the pane so every child re-reads the values main just wrote.
      setResetTick((tick) => tick + 1)
      announce('settings.resetPageDone')
      refreshReset()
    } catch {
      // Nothing was written; the previous snapshot and button state stay truthful.
    }
  }
  // A pane switch cross-dissolves through the View Transitions API: the old pane's snapshot fades
  // into the new one in place (Apple System Settings' move), instead of the old vanishing while the
  // new one rises. Scoped to the panes box by its view-transition-name, so the nav list holds still.
  // flushSync is what makes the DOM swap land inside the transition's callback, as the API requires.
  const choosePane = (id: string): void => {
    // A pane is read from its top. The scroll position belongs to the panes box, which outlives the
    // swap, so without this the new section opened at the old pane's offset - a page whose heading was
    // above the fold.
    if (panesRef.current !== null) panesRef.current.scrollTop = 0
    if (needle !== '') {
      // A clicked result is the person's answer to the search: pin it for as long as the query stands,
      // and bump the tick so clicking the pane already open still scrolls back to its row.
      setPicked(id)
      setJumpTick((tick) => tick + 1)
    } else {
      setPicked(null)
    }
    const doc = document as Document & { startViewTransition?: (update: () => void) => unknown }
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    if (typeof doc.startViewTransition !== 'function' || reduced) {
      setPane(id)
      return
    }
    doc.startViewTransition(() => {
      flushSync(() => setPane(id))
    })
  }
  const focusNav = (id: string): void => {
    navItemRefs.current.get(id)?.focus()
  }
  const onNavKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number, id: string): void => {
    // K3 wins over K1's wrap on the way up: ArrowUp on the first item leaves the list for the
    // search field; ArrowDown still wraps from the last item back to the first.
    const move = navMove(event.key, index, results.length, { firstUpToSearch: true })
    if (move.kind === 'none') return
    event.preventDefault()
    if (move.kind === 'search') {
      searchRef.current?.focus()
      return
    }
    const target = results[move.index]?.section
    if (target === undefined || target.id === id) return
    choosePane(target.id)
    announce(target.label)
    focusNav(target.id)
  }
  const onSearchKeyDown = (event: ReactKeyboardEvent<HTMLInputElement>): void => {
    const move = searchMove(event.key, results.length)
    if (move.kind !== 'focus') return
    const target = results[move.index]?.section
    if (target === undefined) return
    event.preventDefault()
    choosePane(target.id)
    announce(target.label)
    focusNav(target.id)
  }
  const dialogRef = useRef<HTMLDivElement>(null)
  const panesRef = useRef<HTMLDivElement>(null)
  /** The control that had focus when settings opened; every close path hands focus back to it. */
  const openerRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)
  // Captured during the render that opens the dialog, before the search field's autoFocus takes focus
  // in the commit: afterwards document.activeElement is the search field, not the button behind it.
  if (open !== wasOpenRef.current) {
    wasOpenRef.current = open
    if (open) {
      const active = document.activeElement
      if (active instanceof HTMLElement && active !== document.body) openerRef.current = active
    }
  }

  // A click names its control even where the browser does not move focus to it (a programmatic click, or
  // a platform where a button does not take focus on click): remember the clicked control so closing
  // still has somewhere to hand focus back to. Only while closed - clicks inside the dialog are not openers.
  useEffect(() => {
    if (open) return
    const remember = (event: MouseEvent): void => {
      const target = event.target
      if (!(target instanceof Element)) return
      const control = target.closest<HTMLElement>('button, a[href], input, select, textarea, [role="button"]')
      if (control !== null) openerRef.current = control
    }
    document.addEventListener('click', remember, true)
    return () => document.removeEventListener('click', remember, true)
  }, [open])

  // A search belongs to the visit that typed it: reopening the surface starts from the whole list,
  // not from a filter that would look like a missing section.
  useEffect(() => {
    if (!open) return
    setQuery('')
    setPicked(null)
    setLiveRows(new Map())
  }, [open])

  // Focus stays inside the dialog while it is open: Tab and Shift+Tab wrap between the first and the
  // last focusable control instead of walking out into the page behind the overlay, which is still in
  // the DOM and would otherwise take focus at the dialog's end. Capture phase, so an inner control that
  // stops propagation cannot let the key escape; the same handler pulls focus back in if a pane swap
  // dropped it to <body>.
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Tab') return
      const dialog = dialogRef.current
      if (dialog === null) return
      event.preventDefault()
      nextFocusable(focusableIn(dialog), document.activeElement, event.shiftKey)?.focus()
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => document.removeEventListener('keydown', onKeyDown, true)
  }, [open])

  // Done, Escape and the scrim all clear the owner flag immediately, then keep the DOM for the 80ms
  // exit. `pageHidden` follows the flag, so the native page returns on the same frame as the close
  // gesture and covers the fading shell; the exit never leaves an empty rectangle.
  const page = useExitWhenClosed<HTMLDivElement>(open, () => setSettingsOpen(false), 80)
  const close = (): void => {
    setSettingsOpen(false)
    page.requestExit()
    // Hand focus back to the control that opened settings (the sidebar's settings button, usually):
    // without it Esc leaves the keyboard user on <body> with no ring to continue from.
    openerRef.current?.focus()
    openerRef.current = null
  }

  // Rows of the pane on screen, including the values its controls hold now. Read after paint and
  // again as async data lands (a pane's IPC read fills its rows after the first frame), so a
  // profile's name, an extension's title or a typed URL is searchable like any indexed row.
  useEffect(() => {
    if (!open || current === null) return
    let cancelled = false
    const paneId = current
    const collect = (): void => {
      if (cancelled) return
      const root = panesRef.current
      if (root === null) return
      const texts = collectLiveRows(root)
      setLiveRows((previous) => {
        const before = previous.get(paneId)
        if (
          before !== undefined &&
          before.length === texts.length &&
          before.every((text, index) => text === texts[index])
        ) {
          return previous
        }
        const next = new Map(previous)
        next.set(paneId, texts)
        return next
      })
    }
    const timers = [0, 150, 400, 900, 1600].map((ms) => window.setTimeout(collect, ms))
    return () => {
      cancelled = true
      for (const timer of timers) window.clearTimeout(timer)
    }
  }, [open, current])

  // C2 (#254): the panes box shows a fade at each edge that still hides content. Both flags are read
  // from the box itself - on scroll, when the box resizes, and when the mounted pane's height changes
  // (rows arrive from the main process after the first frame) - so a short pane shows neither edge
  // and a scrolled pane shows only the edge it is moving away from. The 1px slack keeps fractional
  // scroll offsets at 130/140% text size from lighting an edge that is already at rest.
  useEffect(() => {
    if (!open) return
    const root = panesRef.current
    if (root === null) return
    const measure = (): void => {
      const room = root.scrollHeight - root.clientHeight
      const top = root.scrollTop > 1
      const bottom = room - root.scrollTop > 1
      setScrollEdges((previous) => (previous.top === top && previous.bottom === bottom ? previous : { top, bottom }))
    }
    measure()
    root.addEventListener('scroll', measure, { passive: true })
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    const content = root.firstElementChild
    if (content !== null) observer.observe(content)
    return () => {
      root.removeEventListener('scroll', measure)
      observer.disconnect()
    }
  }, [open, current])

  const topRow = currentHit?.hits[0]?.row
  const topLabel = topRow === undefined ? null : language === 'en' ? topRow.en : topRow.zh
  const highlightRef = useRef<HTMLElement | null>(null)
  const highlightTimerRef = useRef<number | null>(null)

  // Leaving the dialog must not leave a wash or its timer running behind it.
  useEffect(() => {
    if (open) return
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current)
    highlightTimerRef.current = null
    highlightRef.current?.classList.remove(HIGHLIGHT_CLASS)
    highlightRef.current = null
  }, [open])

  // Jump to the row a search found: wait briefly for a pane whose rows arrive from the main process,
  // scroll the row into the middle of the panes box and wash it with the accent for a moment. The
  // class draws the wash; the timer removes it, so the highlight cannot outlive the search.
  useEffect(() => {
    if (!open || needle === '' || current === null) {
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current)
      highlightTimerRef.current = null
      highlightRef.current?.classList.remove(HIGHLIGHT_CLASS)
      highlightRef.current = null
      return
    }
    const root = panesRef.current
    if (root === null) return
    let cancelled = false
    let retry = 0
    let observer: ResizeObserver | null = null
    const started = performance.now()
    const run = (): void => {
      if (cancelled) return
      const target = findSettingsRow(root, topLabel, needle)
      if (target === null) {
        if (performance.now() - started < 1600) retry = window.setTimeout(run, 80)
        return
      }
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current)
      highlightRef.current?.classList.remove(HIGHLIGHT_CLASS)
      highlightRef.current = target
      target.classList.add(HIGHLIGHT_CLASS)
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      const behavior: ScrollBehavior = reduced ? 'auto' : 'smooth'
      const place = (instant = false): void => {
        if (cancelled || !target.isConnected) return
        const box = root.getBoundingClientRect()
        const rect = target.getBoundingClientRect()
        // Rows above the target can arrive from the main process after the first frame and push it
        // out of view; re-centre it whenever it has slipped out while the wash is still on.
        if (rect.top >= box.top && rect.bottom <= box.bottom) return
        // A layout shift is corrected in the same frame it happens: an animated correction would
        // leave the row half out of view while it chases the growing card.
        target.scrollIntoView({ block: 'center', inline: 'nearest', behavior: instant ? 'auto' : behavior })
      }
      place()
      const settle = [160, 400, 800, 1200].map((ms) => window.setTimeout(() => place(), ms))
      // A card that grows after the settle passes (the import list lands around 1.3s) can push the
      // target past the fold; follow the target and its pane for as long as the wash is on.
      if (typeof ResizeObserver === 'function') {
        observer = new ResizeObserver(() => place(true))
        observer.observe(target)
        const pane = target.closest<HTMLElement>('.settings-pane') ?? root
        if (pane !== target) observer.observe(pane)
      }
      highlightTimerRef.current = window.setTimeout(() => {
        for (const timer of settle) window.clearTimeout(timer)
        observer?.disconnect()
        observer = null
        target.classList.remove(HIGHLIGHT_CLASS)
        if (highlightRef.current === target) highlightRef.current = null
        highlightTimerRef.current = null
      }, HIGHLIGHT_MS)
    }
    run()
    return () => {
      cancelled = true
      window.clearTimeout(retry)
      observer?.disconnect()
      observer = null
    }
  }, [open, current, needle, jumpTick, topLabel, language])

  if (!page.mounted) return null

  return (
    <SettingsResetProvider value={resetContext}>
    <div
      className={`overlay${page.leaving ? ' leaving' : ''}`}
      onAnimationEnd={page.onAnimationEnd}
      onMouseDown={(event) => {
        if (event.target !== event.currentTarget) return
        // The press must not run its default focus change: close() hands focus back to the opener, and
        // the browser's own handling of a press on the non-focusable overlay moves it to <body> right
        // after - the same dead end Esc used to leave. preventDefault stops that without cancelling
        // the click, so the scrim still dismisses on the same press.
        event.preventDefault()
        close()
      }}
      role="presentation"
    >
      <div
        aria-label={t('settings.title')}
        aria-modal="true"
        className={`dialog settings-dialog${motionLive ? ' motion-live' : ''}${page.leaving ? ' leaving' : ''}`}
        ref={dialogRef}
        onKeyDown={(event) => {
          // Every other dialog in the window closes on Esc; a modal that cannot be dismissed from the
          // keyboard is the one place that rule was missing. Inner editors stop the event, so Esc
          // first cancels the thing being edited and only then closes the page.
          if (event.key === 'Escape') {
            event.preventDefault()
            event.stopPropagation()
            close()
            return
          }
          // K2: Ctrl+1..9 jumps to the Nth visible section while the dialog is open. It is local to
          // this dialog (not in the global action table), yields to a shortcut the table already
          // occupies, and stays out of text fields and nested dialogs/editors.
          const digit = navDigitFromEvent(event)
          if (digit === null || event.defaultPrevented) return
          if (isEditableTarget(event.target) || isEditableTarget(document.activeElement)) return
          if (isNestedSurface(event.target, dialogRef.current)) return
          if (reservedDigits.has(digit)) return
          const target = results[digit - 1]?.section
          if (target === undefined) return
          event.preventDefault()
          const focusInNav = navListRef.current?.contains(document.activeElement) ?? false
          choosePane(target.id)
          announce(target.label)
          if (focusInNav) focusNav(target.id)
        }}
        role="dialog"
      >
        <header className="settings-head">
          <h2>{t('settings.title')}</h2>
          <button className="primary" onClick={close} type="button">{t('settings.done')}</button>
          <p aria-atomic="true" aria-live="polite" className="settings-live" role="status">
            <span key={announcement.seq}>{announcement.key === '' ? '' : t(announcement.key)}</span>
          </p>
        </header>

        <div className="settings-body">
          <nav aria-label={t('settings.paneLabel')} className="settings-nav">
            <input
              aria-label={t('settings.search')}
              autoFocus
              className="settings-search"
              onChange={(event) => {
                setQuery(event.target.value)
                setPicked(null)
              }}
              onKeyDown={onSearchKeyDown}
              placeholder={t('settings.search')}
              ref={searchRef}
              type="search"
              value={query}
            />
            <div className="settings-nav-list" ref={navListRef}>
              {results.map((hit, index) => {
                const { id, label, Icon } = hit.section
                const count = Math.max(hit.hits.length, hit.liveHits)
                const firstRow = hit.hits[0]?.row
                const firstLabel = firstRow === undefined ? undefined : language === 'en' ? firstRow.en : firstRow.zh
                return (
                  <button
                    aria-current={id === current ? 'page' : undefined}
                    aria-keyshortcuts={`Control+${index + 1}`}
                    className="settings-nav-item"
                    key={id}
                    onClick={() => choosePane(id)}
                    onKeyDown={(event) => onNavKeyDown(event, index, id)}
                    ref={(node) => {
                      if (node === null) navItemRefs.current.delete(id)
                      else navItemRefs.current.set(id, node)
                    }}
                    tabIndex={id === current ? 0 : -1}
                    title={needle !== '' ? firstLabel : undefined}
                    type="button"
                  >
                    <Icon aria-hidden size={16} />
                    <span className="settings-nav-label">{t(label)}</span>
                    {needle !== '' && count > 0 ? (
                      <span className="settings-nav-count">{count}</span>
                    ) : null}
                  </button>
                )
              })}
            </div>
            {/* K4: one quiet line under the wide list; the narrow layout swaps the list for the
                native select, where the arrows already work and this line is hidden. */}
            {narrowNav ? null : (
              <p
                className="settings-nav-hint"
                style={{
                  margin: 'auto 0 0',
                  padding: '0 12px',
                  color: 'var(--ink-faint)',
                  fontSize: 'calc(12px * var(--font-scale))'
                }}
              >
                {navCopy.hint}
              </p>
            )}
            {/* Narrow: the same list as one compact control, so the pane keeps the page's width. */}
            <select
              aria-label={t('settings.paneLabel')}
              className="settings-nav-select"
              onChange={(event) => choosePane(event.target.value)}
              value={current ?? ''}
            >
              {results.map(({ section: { id, label } }) => (
                <option key={id} value={id}>{t(label)}</option>
              ))}
            </select>
          </nav>

          <div className="settings-main">
            {/* Wide: the right column names the pane it shows, matching the highlighted nav row. Not an
                h3 - the card headings own that tier and their per-pane counts are pinned (#249). */}
            {currentPane === undefined ? null : (
              <div className="settings-pane-head">
                <div className="settings-pane-head-row">
                  <h2 className="settings-pane-title">{t(currentPane.label)}</h2>
                  <button
                    aria-disabled={headerResetDisabled ? 'true' : undefined}
                    className="ghost settings-reset-page"
                    disabled={headerResetNativeDisabled}
                    onBlur={() => setHeaderResetFocused(false)}
                    onClick={() => void runHeaderReset()}
                    onFocus={() => setHeaderResetFocused(true)}
                    type="button"
                  >
                    {headerResetLabel}
                  </button>
                </div>
              </div>
            )}
            <div className="settings-panes-shell">
              <div
                aria-label={currentPane === undefined ? undefined : t(currentPane.label)}
                className="settings-panes"
                ref={panesRef}
                role={currentPane === undefined ? undefined : 'region'}
              >
                {currentPane === undefined ? (
                  <p className="hint settings-empty">{t('settings.noMatches')}</p>
                ) : (
                  // Keyed: each pane mounts afresh as it is chosen, so its data is read now rather than
                  // whenever the surface was first opened. A page reset bumps the key so every child
                  // re-reads the values main just wrote.
                  <div className="settings-pane" key={`${currentPane.id}:${resetTick}`}>
                    <currentPane.Pane />
                  </div>
                )}
              </div>
              {/* The two scroll-edge fades. aria-hidden: decoration, the scroll position carries the state. */}
              <div
                aria-hidden="true"
                className="settings-scroll-fade settings-scroll-fade-top"
                data-visible={scrollEdges.top ? 'true' : 'false'}
              />
              <div
                aria-hidden="true"
                className="settings-scroll-fade settings-scroll-fade-bottom"
                data-visible={scrollEdges.bottom ? 'true' : 'false'}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
    </SettingsResetProvider>
  )
}
