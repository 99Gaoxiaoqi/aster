/**
 * The behaviour block on the settings page: the three tidying rules and the route table.
 *
 * Same two rules as the adblock block, and for the same reason:
 *
 *   1. Show what was read. Every channel returns the whole state and the answer overwrites local
 *      state unconditionally - an optimistic toggle that disagrees with the file is how a switch ends
 *      up looking on while the setting is off.
 *   2. Do not claim an effect the feature cannot have. The tidying rules rewrite a title or a
 *      filename at the moment it is created; nothing retroactive happens, and the copy says so
 *      rather than implying the list is being cleaned as you watch.
 *
 * The route table is edited as text - one rule per line, `pattern -> kind[:target]` - because a form
 * with four fields per rule is a lot of scaffolding for something people write by hand. The parser is
 * here rather than in main so a bad line is refused before it is sent.
 */
import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { formatRouteLine, parseRouteLine, type RouteRule } from './route-lines'

interface BehaviourState {
  tidyTabTitles: boolean
  tidyDownloadNames: boolean
  cleanAfterMinutes: number
  routes: RouteRule[]
}

const EMPTY: BehaviourState = {
  tidyTabTitles: false,
  tidyDownloadNames: false,
  cleanAfterMinutes: 0,
  routes: []
}

export function BehaviourSettings(): ReactElement {
  const [values, setValues] = useState<BehaviourState | null>(null)
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [savedAt, setSavedAt] = useState(0)

  const adopt = useCallback((next: unknown) => {
    if (next === null || typeof next !== 'object') return
    const state = next as BehaviourState
    setValues({
      tidyTabTitles: state.tidyTabTitles === true,
      tidyDownloadNames: state.tidyDownloadNames === true,
      cleanAfterMinutes: typeof state.cleanAfterMinutes === 'number' ? state.cleanAfterMinutes : 0,
      routes: Array.isArray(state.routes) ? state.routes : []
    })
    setDraft((state.routes ?? []).map(formatRouteLine).join('\n'))
  }, [])

  useEffect(() => {
    let cancelled = false
    void window.aster.behaviour
      .read()
      .then((next) => {
        if (!cancelled) adopt(next)
      })
      .catch(() => {
        if (!cancelled) setError('读取设置失败')
      })
    return () => {
      cancelled = true
    }
  }, [adopt])

  const write = async (patch: Partial<BehaviourState>) => {
    try {
      const next = await window.aster.behaviour.write(patch as Record<string, unknown>)
      adopt(next)
      setError(null)
      setSavedAt(Date.now())
    } catch {
      setError('保存失败')
    }
  }

  if (values === null) return <p className="hint">{error ?? '读取中…'}</p>

  const applyRoutes = () => {
    const rules: BehaviourState['routes'] = []
    for (const [index, line] of draft.split('\n').entries()) {
      const parsed = parseRouteLine(line)
      if (parsed.error !== undefined) {
        // Refused before it is sent: a rule that silently does not exist looks exactly like a rule
        // that never matched.
        setError(`第 ${index + 1} 行：${parsed.error}`)
        return
      }
      if (parsed.rule !== undefined) rules.push(parsed.rule)
    }
    setError(null)
    void write({ routes: rules })
  }

  return (
    <div>
      <h3>行为</h3>

      <label className="field">
        <span>整理标签标题</span>
        <select
          aria-label="整理标签标题"
          onChange={(event) => void write({ tidyTabTitles: event.target.value === 'on' })}
          value={values.tidyTabTitles ? 'on' : 'off'}
        >
          <option value="off">关</option>
          <option value="on">开</option>
        </select>
        <small>去掉标题里的未读计数和站点后缀；对之后打开的页面生效。</small>
      </label>

      <label className="field">
        <span>整理下载文件名</span>
        <select
          aria-label="整理下载文件名"
          onChange={(event) => void write({ tidyDownloadNames: event.target.value === 'on' })}
          value={values.tidyDownloadNames ? 'on' : 'off'}
        >
          <option value="off">关</option>
          <option value="on">开</option>
        </select>
        <small>去掉文件名里的站点前缀和重复扩展名。</small>
      </label>

      <label className="field">
        <span>空闲标签自动清理</span>
        <select
          aria-label="空闲标签自动清理"
          onChange={(event) => void write({ cleanAfterMinutes: Number(event.target.value) })}
          value={String(values.cleanAfterMinutes)}
        >
          <option value="0">不清理</option>
          <option value="30">30 分钟</option>
          <option value="60">1 小时</option>
          <option value="180">3 小时</option>
        </select>
        <small>只清理未被固定的标签；固定的标签永远不动。</small>
      </label>

      <label className="field">
        <span>链接路由</span>
        <textarea
          aria-label="链接路由"
          onChange={(event) => setDraft(event.target.value)}
          onBlur={applyRoutes}
          rows={5}
          spellCheck={false}
          value={draft}
        />
        <small>
          一行一条：<code>匹配规则 -&gt; external</code> 交给系统浏览器，
          <code>匹配规则 -&gt; rewrite:目标</code> 改写到别的地址；<code>#</code> 开头是注释。
          没有规则时行为完全不变。
        </small>
      </label>

      {error !== null ? <p className="chat-error" role="alert">{error}</p> : null}
      {error === null && savedAt > 0 ? <p className="hint">已保存</p> : null}
    </div>
  )
}
