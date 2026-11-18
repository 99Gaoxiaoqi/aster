import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { useTranslate } from './use-i18n'

import type { McpState } from '../../shared/types'

/**
 * The external-tools block on the settings page.
 *
 * What it shows is what the servers said, in their words where there are words: a server that failed
 * to start has a reason, and a page that renders "0 tools" for a missing API key is a page that sends
 * its reader to the config file to look for a typo that is not there.
 *
 * The file itself is edited outside this page (`%APPDATA%\Aster\mcp.json`), and the path is printed
 * rather than hidden: this is a power feature, and the people who use it already edit files.
 */
export function McpSettings(): ReactElement {
  const t = useTranslate()
  const [state, setState] = useState<McpState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const adopt = useCallback((next: unknown) => {
    if (next === null || typeof next !== 'object') return
    const typed = next as McpState
    setState({ states: Array.isArray(typed.states) ? typed.states : [], problem: typed.problem ?? null })
  }, [])

  useEffect(() => {
    let cancelled = false
    void window.aster.agent
      .mcp.states()
      .then((next) => {
        if (!cancelled) adopt(next)
      })
      .catch(() => {
        if (!cancelled) setError(t('mcp.readFailed'))
      })
    return () => {
      cancelled = true
    }
  }, [adopt])

  const reload = async () => {
    setBusy(true)
    try {
      adopt(await window.aster.agent.mcp.reload())
      setError(null)
    } catch {
      setError(t('mcp.reloadFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <h3>{t('mcp.title')}</h3>
      <p className="hint">
        {t('mcp.intro')}
      </p>

      {state === null ? <p className="hint">{error ?? t('mcp.reading')}</p> : null}

      {state !== null && state.problem !== null ? (
        <p className="chat-error" role="alert">
          {t('mcp.problem', { problem: state.problem })}
        </p>
      ) : null}

      {state !== null && state.states.length === 0 && state.problem === null ? (
        <p className="hint">{t('mcp.empty')}</p>
      ) : null}

      {state !== null && state.states.length > 0 ? (
        <ul className="mcp-list">
          {state.states.map((server) => (
            <li key={server.name}>
              <strong>{server.name}</strong>
              <span className={`mcp-status mcp-status-${server.status}`}>
                {/* Literal keys, not `'mcp.status.' + status`: a built key cannot be checked - the catalog gate
                    only sees keys written out, so a typo in the suffix would ship as a missing marker. */}
                {server.status === 'ready'
                  ? t('mcp.status.ready')
                  : server.status === 'starting'
                    ? t('mcp.status.starting')
                    : server.status === 'failed'
                      ? t('mcp.status.failed')
                      : t('mcp.status.stopped')}
              </span>
              {server.reason === undefined ? null : <small>{server.reason}</small>}
              {server.tools.length > 0 ? (
                <small>{server.tools.map((tool) => tool.name).join('、')}</small>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}

      <button onClick={() => void reload()} disabled={busy} type="button">
        {busy ? t('mcp.reloading') : t('mcp.reload')}
      </button>
    </div>
  )
}
