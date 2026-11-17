import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { CLEAR_COPY, CLEAR_KINDS, type ClearCounts, type ClearKind } from '../../shared/clear-data'

/**
 * The clearing block on the settings page.
 *
 * Two rules, both about not surprising the person:
 *
 *   Counts are read when the block appears and again after a clear, and they are never estimated. A
 *   row reading "0 条" has to mean there was nothing there, because the alternative reading - "we
 *   cleared it and are showing you the result" - is indistinguishable from a feature that does nothing.
 *
 *   The button takes two presses, and the second one names what it is about to destroy. A single press
 *   that clears cookies signs the person out of everything, and that is not a mistake anyone can undo
 *   by pressing the same button again.
 */
export function ClearDataSettings(): ReactElement {
  const [counts, setCounts] = useState<ClearCounts | null>(null)
  const [selected, setSelected] = useState<ClearKind[]>([])
  const [confirming, setConfirming] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const refresh = useCallback(async () => {
    try {
      setCounts((await window.aster.data.counts()) as ClearCounts)
      setError(null)
    } catch {
      setError('读不到当前的数据量')
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // The confirmation lapses on its own: a button that stays armed is a button that fires on the
  // second thought of somebody who forgot they had pressed it.
  useEffect(() => {
    if (!confirming) return
    const timer = setTimeout(() => setConfirming(false), 6000)
    return () => clearTimeout(timer)
  }, [confirming])

  const toggle = (kind: ClearKind) => {
    setConfirming(false)
    setMessage(null)
    setSelected((current) => (current.includes(kind) ? current.filter((entry) => entry !== kind) : [...current, kind]))
  }

  const run = async () => {
    if (!confirming) {
      setConfirming(true)
      return
    }
    setConfirming(false)
    try {
      const result = await window.aster.data.clear(selected)
      const names = result.cleared.map((kind) => CLEAR_COPY[kind as ClearKind]?.title ?? kind).join('、')
      setMessage(names === '' ? '什么都没清。' : `已清除：${names}`)
      setError(result.unknown.length > 0 ? `有不认识的选择：${result.unknown.join('、')}（那几个没清）` : null)
      setSelected([])
      await refresh()
    } catch {
      setError('清除失败')
    }
  }

  return (
    <div>
      <h3>清除浏览数据</h3>
      <p className="hint">每一项单独选，因为它们的代价不一样：Cookie 会让你在每个网站退出登录。</p>

      <ul className="clear-list">
        {CLEAR_KINDS.map((kind) => (
          <li key={kind}>
            <label className="field">
              <span>
                <input
                  checked={selected.includes(kind)}
                  onChange={() => toggle(kind)}
                  type="checkbox"
                />{' '}
                {CLEAR_COPY[kind].title}
                {counts === null ? '' : `：${counts[kind] ?? 0} ${kind === 'cache' ? 'MB' : '条'}`}
              </span>
              <small>{CLEAR_COPY[kind].cost}</small>
            </label>
          </li>
        ))}
      </ul>

      <button disabled={selected.length === 0} onClick={() => void run()} type="button">
        {confirming ? `确定清除：${selected.map((kind) => CLEAR_COPY[kind].title).join('、')}` : '清除选中的'}
      </button>

      {error !== null ? (
        <p className="chat-error" role="alert">
          {error}
        </p>
      ) : null}
      {message !== null ? <p className="hint">{message}</p> : null}
      {counts === null && error === null ? <p className="hint">读取中…</p> : null}
    </div>
  )
}
