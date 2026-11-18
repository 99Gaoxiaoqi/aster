import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'

import { describeAge } from './relative-time'
import { useTranslate } from './use-i18n'
import { filterSkills, saveState, sortSkills } from './skills-list'
import type { SkillRow } from './skills-list'

/**
 * The skills panel: what exists on disk, what it says, and a way to change it.
 *
 * The list is read from the store every time the panel opens rather than cached: skills are written by
 * the agent and by other tools while the app is running, and a cached list would silently disagree
 * with the folder it describes.
 */
export function SkillsView(): ReactElement {
  const t = useTranslate()
  const [rows, setRows] = useState<SkillRow[]>([])
  const [query, setQuery] = useState('')
  const [selected, setSelected] = useState<SkillRow | null>(null)
  const [draft, setDraft] = useState('')
  const [saved, setSaved] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [read, setRead] = useState(false)

  useEffect(() => {
    let mounted = true
    void window.aster.skills
      .list()
      .then((next) => {
        if (!mounted) return
        setRows(sortSkills(next))
        setRead(true)
      })
      .catch(() => {
        setNotice('读取失败：后台没有响应')
        setRead(true)
      })
    return () => {
      mounted = false
    }
  }, [])

  useEffect(() => {
    if (selected === null) return
    let mounted = true
    setNotice('')
    void window.aster.skills
      .read(selected.name)
      .then((content) => {
        if (!mounted) return
        setDraft(content)
        setSaved(content)
      })
      .catch(() => {
        if (mounted) setNotice('读取这个技能失败')
      })
    return () => {
      mounted = false
    }
  }, [selected])

  const visible = useMemo(() => filterSkills(rows, query), [rows, query])
  const state = saveState(selected, draft, saved)
  const now = Date.now()

  const save = (): void => {
    if (selected === null || !state.canSave) return
    setNotice('')
    void window.aster.skills
      .save(selected.name, draft)
      .then((next) => {
        setSaved(draft)
        // The store tells us what it actually wrote; using its timestamp keeps the list honest.
        setRows((current) =>
          sortSkills(current.map((row) => (row.name === next.name ? { ...row, updatedAt: next.updatedAt, file: next.file } : row)))
        )
        setNotice('已保存')
      })
      .catch(() => setNotice('保存失败，未写入'))
  }

  return (
    <section className="skills-view" aria-label="技能">
      <div className="skills-row">
        <input
          className="skills-input"
          value={query}
          placeholder="按名字或路径筛选"
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>

      {!read ? <p className="skills-status">正在读取…</p> : null}
      {read && rows.length === 0 ? <p className="skills-empty">还没有技能。</p> : null}
      {read && rows.length > 0 && visible.length === 0 ? <p className="skills-empty">没有匹配的技能。</p> : null}

      <ul className="skills-list">
        {visible.map((row) => (
          <li key={row.name}>
            <button
              type="button"
              className={selected?.name === row.name ? 'skills-item skills-item-active' : 'skills-item'}
              onClick={() => setSelected(row)}
            >
              <span className="skills-name">{row.name}</span>
              <span className="skills-age">{describeAge(row.updatedAt, now, t)}</span>
            </button>
          </li>
        ))}
      </ul>

      {selected !== null ? (
        <div className="skills-editor">
          <div className="skills-path">{selected.file}</div>
          <textarea
            className="skills-textarea"
            value={draft}
            onChange={(event) => setDraft(event.target.value)}
            spellCheck={false}
          />
          <div className="skills-row">
            <button type="button" className="skills-button" disabled={!state.canSave} onClick={save}>
              保存
            </button>
            <span className="skills-status">
              {state.canSave
                ? ''
                : state.reason === 'unchanged'
                  ? '没有改动'
                  : state.reason === 'empty'
                    ? '内容为空，未保存'
                    : ''}
            </span>
          </div>
        </div>
      ) : null}

      {notice !== '' ? <p className="skills-status">{notice}</p> : null}
    </section>
  )
}
