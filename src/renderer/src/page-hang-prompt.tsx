/**
 * The line that asks what to do about a page that stopped responding.
 *
 * It reads the shell event stream, like the CPU banner: main owns the state machine, the grace period and the
 * tab, and only speaks when the answer changes. Half of those rules exist because a hung page can nag - repeated
 * `unresponsive` reports must not re-open a dialog the person dismissed - and none of them are re-decided here.
 *
 * A refusal is shown, not swallowed: "stop" after the page recovered is a click that did nothing, and the one
 * sentence that explains it is the difference between a browser that is honest and one that looks broken.
 */
import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { useTranslate } from './use-i18n'
import { useExitWhenClosed } from './use-exit-presence'

interface HangDialog {
  title: string
  body: string
  since: number
}

export function PageHangPrompt(): ReactElement | null {
  const t = useTranslate()
  const [dialog, setDialog] = useState<HangDialog | null>(null)
  const [notice, setNotice] = useState('')
  /**
   * Main closes this by sending a null dialog - after "wait", after "stop", or when the page recovers
   * on its own. The bar keeps the last dialog while it fades so that answer does not look like a cut.
   */
  const [shown, setShown] = useState<HangDialog | null>(null)
  const hang = useExitWhenClosed<HTMLDivElement>(dialog !== null, () => setShown(null), 80)
  useEffect(() => {
    if (dialog !== null) setShown(dialog)
  }, [dialog])

  useEffect(
    () =>
      window.aster.onEvent((event) => {
        const payload = event as unknown as { type?: string; dialog?: HangDialog | null }
        if (payload.type !== 'hang') return
        setDialog(payload.dialog ?? null)
        if (payload.dialog) setNotice('')
      }),
    []
  )

  const answer = async (op: 'wait' | 'stop'): Promise<void> => {
    try {
      const result = await window.aster.page.hang(op)
      if (op === 'stop' && !result.stopped) {
        setNotice(result.reason === 'already-recovered' ? t('hang.recovered') : t('hang.notHanging'))
      }
    } catch {
      setNotice(t('hang.failed'))
    }
  }

  if (shown === null) return null

  return (
    <div className={`hang-bar${hang.leaving ? ' leaving' : ''}`} inert={ hang.leaving || undefined } onAnimationEnd={hang.onAnimationEnd} role="alert">
      <strong>{t('hang.title')}</strong>
      <span>{t('hang.body')}</span>
      <button type="button" className="hang-action" onClick={() => void answer('wait')}>
        {t('hang.wait')}
      </button>
      <button type="button" className="hang-action" onClick={() => void answer('stop')}>
        {t('hang.stop')}
      </button>
      {notice === '' ? null : <span className="hang-notice">{notice}</span>}
    </div>
  )
}
