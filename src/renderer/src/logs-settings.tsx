import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { logsCopy } from './copy/stability'
import { useLanguage } from './use-i18n'

/** Settings › General: the tail of main.log, where uncaught main-process failures are recorded. */
export function LogsSettings(): ReactElement {
  const copy = logsCopy(useLanguage())
  const [snapshot, setSnapshot] = useState<{ path: string; lines: string[] } | null>(null)
  const [failed, setFailed] = useState(false)

  const load = useCallback(() => {
    setFailed(false)
    void window.aster.logs
      .recent()
      .then((next) => setSnapshot(next))
      .catch(() => setFailed(true))
  }, [])

  useEffect(() => {
    load()
  }, [load])

  return (
    <div className="logs-settings">
      <h3>{copy.title}</h3>
      <p className="hint">{copy.hint}</p>
      <div className="logs-actions">
        <button className="ghost" onClick={load} type="button">
          {copy.refresh}
        </button>
        {snapshot !== null ? (
          <span className="logs-path" title={snapshot.path}>
            {copy.path}: {snapshot.path}
          </span>
        ) : null}
      </div>
      {failed ? (
        <p className="settings-error" role="alert">
          {copy.failed}
        </p>
      ) : snapshot === null || snapshot.lines.length === 0 ? (
        <p className="settings-status">{copy.empty}</p>
      ) : (
        <pre className="logs-view">{snapshot.lines.join('\n')}</pre>
      )}
    </div>
  )
}
