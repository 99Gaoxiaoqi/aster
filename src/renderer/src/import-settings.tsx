import { useCallback, useState } from 'react'
import type { ReactElement } from 'react'

/**
 * Importing bookmarks from another browser, on the settings page.
 *
 * This block exists because of where the feature started: the first-run wizard. A wizard can be skipped, and
 * skipping it marks first-run as answered, so a feature whose only door is in the wizard becomes unreachable for
 * anyone who skipped. The rule the team landed on is that a surface shown once has to answer "where does this go
 * after they skip it" - and the answer here is a second door, not a better sentence.
 *
 * Counts are what the library actually took, never what the scan planned: if the store refuses a bookmark, the
 * number on screen has to drop, or the screen is describing an intention instead of a result.
 */
type Browser = 'chrome' | 'edge'

type Found = { path: string; bookmarkCount: number }

type Outcome = { added: number; skipped: number; problems: string[] }

type ImportApi = {
  scan: (browser: Browser) => Promise<{ profiles: Array<{ path: string; readable: boolean; bookmarkCount: number }> }>
  apply: (choice: { files: string[] }) => Promise<Outcome>
}

function importApi(): ImportApi | null {
  const candidate = (window as unknown as { aster?: { import?: ImportApi } }).aster?.import
  return candidate && typeof candidate.scan === 'function' && typeof candidate.apply === 'function' ? candidate : null
}

export function ImportSettings(): ReactElement {
  const [browser, setBrowser] = useState<Browser>('chrome')
  const [found, setFound] = useState<Found[]>([])
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const api = importApi()

  const scan = useCallback(async () => {
    if (!api) {
      setError('导入功能尚未就绪。')
      return
    }
    setBusy(true)
    setError(null)
    setOutcome(null)
    try {
      const result = await api.scan(browser)
      const readable = result.profiles.filter((profile) => profile.readable)
      setFound(readable.map((profile) => ({ path: profile.path, bookmarkCount: profile.bookmarkCount })))
      if (readable.length === 0) {
        setError(
          result.profiles.length === 0
            ? `没有找到 ${browser === 'chrome' ? 'Chrome' : 'Edge'} 的书签文件。`
            : '找到了书签文件，但读不出来（格式可能已经改变）。'
        )
      }
    } catch {
      setError('读取书签失败。')
    } finally {
      setBusy(false)
    }
  }, [api, browser])

  const apply = useCallback(async () => {
    if (!api) return
    setBusy(true)
    setError(null)
    try {
      setOutcome(await api.apply({ files: found.map((entry) => entry.path) }))
    } catch {
      setError('导入失败。')
    } finally {
      setBusy(false)
    }
  }, [api, found])

  const planned = found.reduce((total, entry) => total + entry.bookmarkCount, 0)

  return (
    <section style={{ display: 'grid', gap: 10, paddingTop: 18, borderTop: '1px solid var(--line)' }}>
      <h3 style={{ margin: 0, fontSize: 14 }}>导入书签</h3>
      <p style={{ margin: 0, fontSize: 12, color: 'var(--text-dim)', lineHeight: 1.6 }}>
        从 Chrome 或 Edge 读一次书签。只读取，不改动来源；重复导入不会产生重复条目。
      </p>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <select
          value={browser}
          onChange={(event) => setBrowser(event.target.value as Browser)}
          disabled={busy}
          style={{ fontSize: 12, padding: '4px 6px' }}
        >
          <option value="chrome">Chrome</option>
          <option value="edge">Edge</option>
        </select>
        <button type="button" onClick={() => void scan()} disabled={busy}>
          扫描书签
        </button>
        <button type="button" onClick={() => void apply()} disabled={busy || found.length === 0}>
          导入 {planned} 条
        </button>
      </div>
      {error ? <p style={{ margin: 0, fontSize: 12, color: 'var(--text-dim)' }}>{error}</p> : null}
      {outcome ? (
        <p style={{ margin: 0, fontSize: 12, color: 'var(--text-dim)' }}>
          {/* `outcome` cannot be null in this branch, so no `??` here - the `first-run` wizard needs one because its
              outcome starts as null, and the difference should not read as a missing guard. */}
          新增 {outcome.added} 条，跳过 {outcome.skipped} 条（已经存在、重复，或无法保存为书签）
          {outcome.problems.length > 0 ? `，${outcome.problems.length} 处有问题` : ''}
        </p>
      ) : null}
    </section>
  )
}