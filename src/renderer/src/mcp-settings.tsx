import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'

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
        if (!cancelled) setError('读取失败')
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
      setError('重新加载失败')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <h3>外部工具</h3>
      <p className="hint">
        在 <code>%APPDATA%\Aster\mcp.json</code> 里列出 MCP 服务，保存后点重新加载。一个服务要么是本地命令
        （<code>command</code>），要么是一个 <code>http(s)</code> 地址（<code>url</code>），不能两个都写。
        它的工具会出现在 Agent 的工具列表里，名字以 <code>mcp__</code> 开头。
      </p>

      {state === null ? <p className="hint">{error ?? '读取中…'}</p> : null}

      {state !== null && state.problem !== null ? (
        <p className="chat-error" role="alert">
          配置有问题：{state.problem}
        </p>
      ) : null}

      {state !== null && state.states.length === 0 && state.problem === null ? (
        <p className="hint">没有配置外部工具。只用内置工具时不需要它。</p>
      ) : null}

      {state !== null && state.states.length > 0 ? (
        <ul className="mcp-list">
          {state.states.map((server) => (
            <li key={server.name}>
              <strong>{server.name}</strong>
              <span className={`mcp-status mcp-status-${server.status}`}>
                {server.status === 'ready' ? '就绪' : server.status === 'starting' ? '启动中' : server.status === 'failed' ? '失败' : '已停止'}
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
        {busy ? '重新加载中…' : '重新加载'}
      </button>
    </div>
  )
}
