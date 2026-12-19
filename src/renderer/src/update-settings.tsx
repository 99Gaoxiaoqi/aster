import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { useTranslate } from './use-i18n'

/**
 * The update check on the settings page.
 *
 * One version row, one button, and a field for the feed. The sentence about not installing by itself
 * lives in the row's tooltip: it is a caveat, not a subtitle. The copy says "手动" in as many words:
 * this app does not install anything by itself, and a settings page that leaves that ambiguous is a
 * page that will be asked "did it update?" forever.
 */
const DEFAULT_FEED = 'https://api.github.com/repos/99Gaoxiaoqi/aster/releases/latest'
const FEED_STORAGE = 'aster.update.feed'

export function UpdateSettings(): ReactElement {
  const t = useTranslate()
  const [feed, setFeed] = useState(() => window.localStorage.getItem(FEED_STORAGE) ?? DEFAULT_FEED)
  const [version, setVersion] = useState('')
  const [text, setText] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [link, setLink] = useState<string | null>(null)

  useEffect(() => {
    void window.aster.app
      .version()
      .then((value) => setVersion(String(value ?? '')))
      .catch(() => setVersion(''))
  }, [])

  const check = async () => {
    setBusy(true)
    setText(null)
    setLink(null)
    try {
      window.localStorage.setItem(FEED_STORAGE, feed)
      const result = await window.aster.app.checkUpdate(feed, version)
      setText(result.ok ? (result.text ?? '') : (result.reason ?? t('update.checkFailed')))
      const verdictFeed = result.ok ? result.verdict : undefined
      if (verdictFeed !== undefined && verdictFeed.kind === 'newer' && verdictFeed.feed.url !== '') {
        setLink(verdictFeed.feed.url)
      }
    } catch {
      setText(t('update.checkFailed'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <h3>{t('update.title')}</h3>
      <div className="field">
        <span title={t('update.currentHint')}>{t('update.version')}</span>
        <span className="settings-value">{version === '' ? t('update.reading') : version}</span>
      </div>

      <label className="field field-wide">
        <span title={t('update.feedHint')}>{t('update.feed')}</span>
        <input onChange={(event) => setFeed(event.target.value)} spellCheck={false} type="url" value={feed} />
      </label>

      <button className="ghost" disabled={busy} onClick={() => void check()} type="button">
        {busy ? t('update.checking') : t('update.check')}
      </button>

      {text !== null ? <p className="settings-status">{text}</p> : null}
      {link !== null ? (
        <p className="settings-status">
          <a href={link} rel="noreferrer" target="_blank">
            {link}
          </a>
        </p>
      ) : null}
    </div>
  )
}
