import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'

/**
 * "Make this the default browser", and the truth about what the button can do.
 *
 * Windows lets no application make itself default: the most an app may do is open Settings at its own page,
 * and then read back whether the person chose it. So this surface shows the answer it can actually obtain,
 * and the button says what it does rather than what the user hopes it does. A button labelled "设为默认"
 * that only opens a settings page is a lie the person discovers a week later, when a link still opens
 * somewhere else.
 *
 * The status is read on mount and again after the person comes back from Settings, because the only thing
 * that changes it is an action taken outside this window.
 */
type Answer = 'yes' | 'no' | 'unknown'

export function DefaultBrowserSettings(): ReactElement {
  const [answer, setAnswer] = useState<Answer | null>(null)
  const [detail, setDetail] = useState('')
  const [busy, setBusy] = useState(false)

  const read = (): void => {
    void window.aster.defaultBrowser
      .status()
      .then((result) => {
        setAnswer(result.answer)
        setDetail(result.detail)
      })
      .catch(() => {
        setAnswer('unknown')
        setDetail('读取失败')
      })
  }

  useEffect(() => {
    read()
    // Coming back to this window is the only signal we have that the person may have just changed it, and
    // it costs nothing: a stale "not default" after someone did choose us reads as a bug in the app.
    const onFocus = (): void => read()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [])

  const open = async (): Promise<void> => {
    setBusy(true)
    try {
      const result = await window.aster.defaultBrowser.open()
      // "The page was opened" is not "it is now the default": the sentence below says which of the two
      // happened, because reporting the first as the second is exactly the lie described above.
      setDetail(result.opened ? '已打开系统的「默认应用」设置页，在那一页里选择 Aster。选完回到这里，状态会自己刷新。' : '这个平台打不开设置页。')
    } catch {
      setDetail('打不开设置页。')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <h3>默认浏览器</h3>
      <p className="hint">
        {answer === null
          ? '正在读取…'
          : answer === 'yes'
            ? 'Aster 现在是默认浏览器。'
            : answer === 'no'
              ? 'Aster 现在不是默认浏览器，点下面的按钮去系统设置里选它。'
              : `无法判断${detail === '' ? '' : `：${detail}`}`}
      </p>
      <button disabled={busy} onClick={() => void open()} type="button">
        {busy ? '打开中…' : '打开系统设置'}
      </button>
      {detail !== '' && answer !== 'unknown' ? <p className="hint">{detail}</p> : null}
    </div>
  )
}
