/**
 * Reset-to-defaults plumbing shared by the settings surface and its panes.
 *
 * The settings page owns the defaults table (read once from main), the one live region that says a
 * reset happened, and the header action's enabled state. Panes read the defaults to decide whether a
 * row shows its small reset button, and call `refresh()` after any write so the header button's
 * enabled state follows the store instead of a guess.
 */
import { createContext, useCallback, useContext, useEffect } from 'react'
import type { ReactElement } from 'react'
import { RotateCcw } from 'lucide-react'
import { useTranslate } from './use-i18n'
import { isDefaultResetValue, sameResetValue } from './settings-reset-model'

export interface KeyResetAction {
  enabled: boolean
  run: () => void | Promise<void>
}

export interface SettingsResetContextValue {
  defaults: Record<string, unknown>
  /** Re-reads the store's deviations for the header button after a pane write. */
  refresh: () => void
  /** The shortcuts pane registers its own "reset all" here: its table is not in settings.json. */
  registerKeyReset: (action: KeyResetAction | null) => void
  /** Announces a completed reset by catalog key through the dialog's polite live region. */
  announce: (key: string) => void
}

const NOOP = (): void => undefined

const ResetContext = createContext<SettingsResetContextValue>({
  defaults: {},
  refresh: NOOP,
  registerKeyReset: NOOP,
  announce: NOOP
})

export const SettingsResetProvider = ResetContext.Provider

export const useSettingsReset = (): SettingsResetContextValue => useContext(ResetContext)

/** What a resettable pane needs: defaults to compare against, and the header refresh trigger. */
export function useResetDefaults(): {
  defaults: Record<string, unknown>
  isDefault: (key: string, value: unknown) => boolean
  refresh: () => void
  announce: (text: string) => void
} {
  const { defaults, refresh, announce } = useSettingsReset()
  const isDefault = useCallback(
    (key: string, value: unknown) => isDefaultResetValue(defaults, key, value),
    [defaults]
  )
  return { defaults, isDefault, refresh, announce }
}

/** Registers the shortcuts pane's reset-all action while that pane is mounted. */
export function useKeyResetRegistration(enabled: boolean, run: () => void | Promise<void>): void {
  const { registerKeyReset } = useSettingsReset()
  useEffect(() => {
    registerKeyReset({ enabled, run })
    return () => registerKeyReset(null)
  }, [enabled, run, registerKeyReset])
}

/**
 * The small per-row "reset to default" control. Icon plus aria-label; it renders only when the row's
 * value differs from its default, so a default row reserves no space for it.
 */
export function ResetDefaultButton(props: {
  onReset: () => void | Promise<void>
  disabled?: boolean
}): ReactElement {
  const t = useTranslate()
  const label = t('keys.reset')
  return (
    <button
      aria-label={label}
      className="field-reset"
      disabled={props.disabled}
      onClick={() => void props.onReset()}
      title={label}
      type="button"
    >
      <RotateCcw aria-hidden size={14} />
    </button>
  )
}

export { sameResetValue }
