/**
 * The settings page's door to importing from another browser.
 *
 * A second door, not the first: the same panel lives in the first-run wizard, which can be skipped and
 * whose answer is permanent. The rule the team landed on is that a surface shown once has to say where
 * the feature goes afterwards; this section is that answer, and it is the same component, so the two
 * cannot offer different choices.
 */
import type { ReactElement } from 'react'

import { ImportPanel } from './import-panel'
import { useTranslate } from './use-i18n'

export function ImportSettings(): ReactElement {
  const t = useTranslate()
  return (
    <section style={{ display: 'grid', gap: 8 }}>
      <h3 style={{ margin: 0, fontSize: 'calc(13px * var(--font-scale))' }}>{t('import.section')}</h3>
      <p style={{ margin: 0, fontSize: 'calc(12px * var(--font-scale))', color: 'var(--ink-muted)', lineHeight: 1.6 }}>
        {t('import.sectionBody')}
      </p>
      <ImportPanel />
    </section>
  )
}
