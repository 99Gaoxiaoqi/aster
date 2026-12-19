import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'
import { EyeOff } from 'lucide-react'

import { settingsB7Copy } from './copy/settings-b7'
import { SettingsEmptyState } from './settings-empty-state'
import { useLanguage, useTranslate } from './use-i18n'

/**
 * The sites where the selection bar's eye button was used.
 *
 * The list is the undo: a site can only be turned back on from here, because the bar that had the
 * button is the thing that is gone. Reading it on mount rather than holding it in a store keeps this
 * block independent of who else writes settings.
 */
export function SelectionSettings(): ReactElement | null {
  const t = useTranslate()
  const copy = settingsB7Copy(useLanguage())
  const [sites, setSites] = useState<string[]>([])

  useEffect(() => {
    let mounted = true
    void window.aster.settings
      .skills()
      .then((settings) => {
        if (mounted) setSites(settings.hiddenSelectionSites)
      })
      .catch(() => undefined)
    return () => {
      mounted = false
    }
  }, [])

  if (sites.length === 0) {
    return (
      <div className="field-block">
        <h3>{t('settings.hiddenSites')}</h3>
        <SettingsEmptyState
          icon={<EyeOff size={24} strokeWidth={1.75} />}
          title={copy.hiddenSitesTitle}
          body={copy.hiddenSitesBody}
        />
      </div>
    )
  }

  return (
    <div className="field-block">
      <h3>{t('settings.hiddenSites')}</h3>
      <ul className="skills-list">
        {sites.map((site) => (
          <li key={site}>
            <div className="skills-row">
              <span className="skills-name">{site}</span>
              <button
                className="ghost"
                onClick={() => {
                  void window.aster.settings
                    .writeSkills({ hiddenSelectionSites: sites.filter((entry) => entry !== site) })
                    .then((saved) => setSites(saved.hiddenSelectionSites))
                    .catch(() => undefined)
                }}
                type="button"
              >
                {t('settings.restoreSite')}
              </button>
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}
