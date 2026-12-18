import type { ReactElement } from 'react'

import { crashPageCopy } from './copy/stability'
import { useLanguage } from './use-i18n'

/** The shell's answer when the active page's renderer is gone: a way back instead of a blank rectangle. */
export function CrashPage(props: { onReload: () => void }): ReactElement {
  const copy = crashPageCopy(useLanguage())
  return (
    <div className="crash-page" role="alert">
      <div aria-hidden="true" className="empty-mark crash-page-mark">
        !
      </div>
      <h2 className="crash-page-title">{copy.title}</h2>
      <p className="crash-page-detail">{copy.detail}</p>
      <button className="primary" onClick={props.onReload} type="button">
        {copy.reload}
      </button>
    </div>
  )
}
