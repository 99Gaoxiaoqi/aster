/**
 * First run: three steps, skippable, and the browser is usable either way.
 *
 * This is the body of the shell Cindy landed: the mount point, the `firstRunDone` setting and the "an
 * upgrade is not a first run" rule are decided there, and this file fills in the steps.
 *
 * Three decisions, each of which has an obvious wrong version:
 *
 *   Skip is a real answer, on every step. A wizard you must finish is a hostage situation, and importing
 *   somebody else's bookmarks is a convenience, not a requirement.
 *
 *   The import is described before it runs and summarised after, with counts. "导入完成" with no numbers
 *   is indistinguishable from "found nothing", and the whole point of the three empty reasons is that the
 *   person can tell what happened.
 *
 *   Nothing is written to `%APPDATA%` here except the one flag. The wizard decides; the import runs in the
 *   main process, where the file access rules live.
 *
 * The import API is read through a narrow local type rather than `window.aster.import`, because the preload
 * contract is owned elsewhere and may land after this file: when it is absent the wizard says so instead of
 * crashing, and no cast is needed once the real API is added.
 */
import { useCallback, useEffect, useState, type ReactElement } from 'react'

type BrowserKind = 'chrome' | 'edge'

interface ImportApi {
  scan: (browser: BrowserKind) => Promise<{
    profiles: Array<{ path: string; bookmarkCount: number; readable: boolean }>
    problems: string[]
  }>
  apply: (choice: { files: string[]; kinds: Array<'bookmarks'> }) => Promise<{
    added: number
    skipped: number
    problems: string[]
  }>
}

const importApi = (): ImportApi | undefined =>
  (window.aster as unknown as { import?: ImportApi }).import

/**
 * Reading and writing the one flag this wizard owns.
 *
 * Kept as its own narrow surface because `settings.read`/`write` deal in appearance keys only, and
 * `settings.get` answers about provider and proxy. Guarded like the import API: until the channel exists the
 * wizard renders nothing rather than fighting a type it does not own.
 */
interface FirstRunApi {
  get: () => Promise<{ done: boolean } | null>
  markDone: () => Promise<{ done: boolean } | null>
}

const firstRunApi = (): FirstRunApi | undefined =>
  (window.aster as unknown as { firstRun?: FirstRunApi }).firstRun

type Step = 'ask' | 'choose' | 'done'

interface Outcome {
  readonly added: number
  readonly skipped: number
  readonly problems: readonly string[]
}

const panel = {
  position: 'fixed',
  inset: '0',
  display: 'grid',
  placeItems: 'center',
  background: 'var(--backboard)',
  zIndex: 40
} as const

const card = {
  width: 'min(560px, calc(100% - 48px))',
  background: 'var(--surface)',
  color: 'var(--ink)',
  border: '1px solid var(--border)',
  borderRadius: '10px',
  padding: '22px 24px',
  boxShadow: '0 12px 40px var(--shadow-deep)'
} as const

const muted = { color: 'var(--ink-muted)', fontSize: '13px', lineHeight: '1.5' } as const

export const FirstRunWizard = (): ReactElement | null => {
  const [ready, setReady] = useState(false)
  const [needed, setNeeded] = useState(false)
  const [step, setStep] = useState<Step>('ask')
  const [browser, setBrowser] = useState<BrowserKind>('chrome')
  const [files, setFiles] = useState<string[]>([])
  const [found, setFound] = useState<Array<{ path: string; bookmarkCount: number }>>([])
  const [outcome, setOutcome] = useState<Outcome | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const api = firstRunApi()
      if (!api) {
        // No channel yet: behave like the shell before this file filled it in. Showing a wizard that cannot
        // record the answer would ask the same question every launch.
        if (!cancelled) setReady(true)
        return
      }
      try {
        const stored = await api.get()
        if (cancelled) return
        setNeeded(stored !== null && stored.done === false)
      } catch {
        if (!cancelled) setNeeded(false)
      } finally {
        if (!cancelled) setReady(true)
      }
    })()
    return () => {
      cancelled = true
    }
  }, [])

  /** Answers the question whether the person finishes or skips: "asked and declined" is still an answer. */
  const finish = useCallback(async () => {
    try {
      await firstRunApi()?.markDone()
    } catch {
      // A failed write means the wizard returns next launch. Better than hiding it and losing the answer.
    }
    setNeeded(false)
  }, [])

  const scan = useCallback(async () => {
    const api = importApi()
    if (!api) {
      setError('导入功能尚未就绪：preload 还没有暴露 aster:import:*。')
      return
    }
    setBusy(true)
    setError(null)
    try {
      const result = await api.scan(browser)
      const readable = result.profiles.filter((profile) => profile.readable)
      setFound(readable.map((profile) => ({ path: profile.path, bookmarkCount: profile.bookmarkCount })))
      setFiles(readable.map((profile) => profile.path))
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
  }, [browser])

  const apply = useCallback(async () => {
    const api = importApi()
    if (!api) return
    setBusy(true)
    setError(null)
    try {
      const result = await api.apply({ files, kinds: ['bookmarks'] })
      setOutcome({ added: result.added, skipped: result.skipped, problems: result.problems })
      setStep('done')
    } catch {
      setError('导入失败。')
    } finally {
      setBusy(false)
    }
  }, [files])

  if (!ready || !needed) return null

  return (
    <div style={panel} role="dialog" aria-modal="true" aria-label="首次启动">
      <div style={card}>
        {step === 'ask' ? (
          <>
            <h2 style={{ margin: '0 0 8px', fontSize: '18px' }}>要不要从别的浏览器导入书签？</h2>
            <p style={muted}>
              只读那个浏览器的书签文件，不会改动它。可以跳过，之后在设置里也能再做。
            </p>
            <div style={{ display: 'flex', gap: '10px', marginTop: '18px' }}>
              <button type="button" onClick={() => setStep('choose')}>
                导入
              </button>
              <button type="button" onClick={() => void finish()}>
                跳过
              </button>
            </div>
          </>
        ) : null}

        {step === 'choose' ? (
          <>
            <h2 style={{ margin: '0 0 8px', fontSize: '18px' }}>从哪个浏览器导入</h2>
            <div style={{ display: 'flex', gap: '10px', margin: '10px 0' }}>
              {(['chrome', 'edge'] as const).map((kind) => (
                <label key={kind} style={{ display: 'flex', gap: '6px', alignItems: 'center' }}>
                  <input
                    type="radio"
                    name="browser"
                    checked={browser === kind}
                    onChange={() => {
                      setBrowser(kind)
                      setFound([])
                      setFiles([])
                      setError(null)
                    }}
                  />
                  {kind === 'chrome' ? 'Chrome' : 'Edge'}
                </label>
              ))}
            </div>
            <p style={muted}>找到的每一份书签文件都会列出来；已经存在的网址不会重复添加。</p>
            <div style={{ display: 'flex', gap: '10px', marginTop: '14px' }}>
              <button type="button" onClick={() => void scan()} disabled={busy}>
                扫描
              </button>
              <button type="button" onClick={() => void apply()} disabled={busy || files.length === 0}>
                导入 {files.length} 份文件
              </button>
              <button type="button" onClick={() => void finish()}>
                跳过
              </button>
            </div>
            {found.length > 0 ? (
              <ul style={{ ...muted, marginTop: '12px', paddingLeft: '18px' }}>
                {found.map((profile) => (
                  <li key={profile.path}>
                    {profile.path.split('\\').slice(-3).join('\\')}：{profile.bookmarkCount} 条
                  </li>
                ))}
              </ul>
            ) : null}
            {error === null ? null : <p style={{ ...muted, color: 'var(--danger-text)' }}>{error}</p>}
          </>
        ) : null}

        {step === 'done' ? (
          <>
            <h2 style={{ margin: '0 0 8px', fontSize: '18px' }}>导入完成</h2>
            <p style={muted}>
              新增 {outcome?.added ?? 0} 条，跳过 {outcome?.skipped ?? 0} 条（已经在书签里）。
            </p>
            {outcome !== null && outcome.problems.length > 0 ? (
              <p style={muted}>另外跳过了 {outcome.problems.length} 条这个浏览器打不开的记录。</p>
            ) : null}
            <button type="button" style={{ marginTop: '16px' }} onClick={() => void finish()}>
              开始使用
            </button>
          </>
        ) : null}
      </div>
    </div>
  )
}
