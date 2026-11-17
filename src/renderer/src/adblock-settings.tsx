import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import {
  ALLOWLIST_LIMIT,
  blockCountLabel,
  normalizeSite,
  setSiteAllowed,
} from './adblock-allowlist'

/**
 * The adblock block on the settings page.
 *
 * Two rules govern this file, both from the module that owns the engine:
 *
 * 1. **Show what was read, never what we hoped.** Every channel returns the full state, and the
 *    returned value overwrites local state unconditionally. An optimistic update that disagrees with
 *    the store is how a switch ends up looking off while the setting is on.
 * 2. **Do not claim an effect the feature cannot have yet.** The engine is not attached to the
 *    network layer, so there is no count to show; "已拦截 0 个" would be indistinguishable from a
 *    broken feature. The label says it is not wired instead of saying zero.
 */
import type { AdblockReport as AdblockState } from '../../shared/types'

const EMPTY: AdblockState = { enabled: false, rules: [], allowlist: [], blocked: 0 }

export function AdblockSettings(): ReactElement {
  const [state, setState] = useState<AdblockState>(EMPTY)
  const [draft, setDraft] = useState('')
  const [notice, setNotice] = useState('')
  const [read, setRead] = useState(false)

  useEffect(() => {
    let mounted = true
    void window.aster.adblock
      ?.state?.()
      .then((next) => {
        if (!mounted || next === undefined) return
        setState(next)
        setRead(true)
      })
      .catch(() => undefined)
    return () => {
      mounted = false
    }
  }, [])

  const apply = useCallback((next: AdblockState | undefined): void => {
    // The store's answer is the truth; a failed call leaves the previous state on screen.
    if (next !== undefined) setState(next)
  }, [])

  const toggle = (enabled: boolean): void => {
    setNotice('')
    void window.aster.adblock.setEnabled(enabled).then(apply).catch(() => setNotice('保存失败'))
  }

  const addSite = (): void => {
    const site = normalizeSite(draft)
    if (site === null) {
      setNotice('这不像一个站点：需要域名，例如 example.com')
      return
    }
    const result = setSiteAllowed(state.allowlist, site, true)
    if (!result.changed) {
      setNotice(result.reason === 'full' ? '例外列表已满（' + ALLOWLIST_LIMIT + ' 个）' : '这个站点已经在列表里')
      return
    }
    void window.aster.adblock
      ?.setSiteAllowed?.(site, true)
      .then(apply)
      .catch(() => setNotice('保存失败'))
    setDraft('')
    setNotice('')
  }

  const removeSite = (site: string): void => {
    void window.aster.adblock.setSiteAllowed(site, false).then(apply).catch(() => setNotice('保存失败'))
  }

  return (
    <section className="adblock-settings" aria-label="广告拦截">
      <label className="adblock-row">
        <input type="checkbox" checked={state.enabled} onChange={(event) => toggle(event.target.checked)} />
        <span>启用广告拦截</span>
      </label>

      <p className="adblock-status">{blockCountLabel(state.enabled, 'wired', state.blocked)}</p>

      {!read ? <p className="adblock-status">尚未读到当前设置（后台没有响应）</p> : null}

      <div className="adblock-row">
        <input
          className="adblock-input"
          value={draft}
          placeholder="允许显示广告的站点，例如 example.com"
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') addSite()
          }}
        />
        <button type="button" className="adblock-button" onClick={addSite}>
          加入例外
        </button>
      </div>

      <ul className="adblock-list">
        {state.allowlist.map((site) => (
          <li key={site} className="adblock-item">
            <span>{site}</span>
            <button type="button" className="adblock-remove" onClick={() => removeSite(site)}>
              移除
            </button>
          </li>
        ))}
        {state.allowlist.length === 0 ? <li className="adblock-empty">还没有站点例外</li> : null}
      </ul>

      {notice !== '' ? <p className="adblock-status">{notice}</p> : null}
    </section>
  )
}
