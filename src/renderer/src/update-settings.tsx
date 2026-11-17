import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'

/**
 * The update check on the settings page.
 *
 * One button, one sentence, and a field for the feed. It says "手动" in as many words: this app does not
 * install anything by itself, and a settings page that leaves that ambiguous is a page that will be
 * asked "did it update?" forever.
 */
const DEFAULT_FEED = 'https://api.github.com/repos/99Gaoxiaoqi/aster/releases/latest'
const FEED_STORAGE = 'aster.update.feed'

export function UpdateSettings(): ReactElement {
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
      setText(result.ok ? (result.text ?? '') : (result.reason ?? '没查成'))
      const verdictFeed = result.ok ? result.verdict : undefined
      if (verdictFeed !== undefined && verdictFeed.kind === 'newer' && verdictFeed.feed.url !== '') {
        setLink(verdictFeed.feed.url)
      }
    } catch {
      setText('没查成')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <h3>版本与更新</h3>
      <p className="hint">
        当前版本 {version === '' ? '读取中…' : version}。这里只**检查**，不会自己下载或安装：有新版就给你链接，
        装的时候手动运行安装包。
      </p>

      <label className="field">
        <span>更新源</span>
        <input onChange={(event) => setFeed(event.target.value)} spellCheck={false} type="url" value={feed} />
        <small>任何返回 JSON 的地址都行，认得 `version`/`url`/`notes` 或 GitHub 的 `tag_name`/`html_url`/`body`。</small>
      </label>

      <button disabled={busy} onClick={() => void check()} type="button">
        {busy ? '检查中…' : '检查更新'}
      </button>

      {text !== null ? <p className="hint">{text}</p> : null}
      {link !== null ? (
        <p className="hint">
          <a href={link} rel="noreferrer" target="_blank">
            {link}
          </a>
        </p>
      ) : null}
    </div>
  )
}
