import { useEffect, useMemo, useState } from 'react'
import type { ReactElement } from 'react'

import { describeAge } from './relative-time'
import { useTranslate } from './use-i18n'
import { filterSkills, saveState, sortSkills } from './skills-list'
import { usePendingAction } from './pending-action'
import { useShell } from './store'
import { SkillMarketView } from './skill-market-view'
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
  const [tab, setTab] = useState<'mine' | 'market'>('mine')
  const [reloadKey, setReloadKey] = useState(0)
  /** The skill whose delete is waiting for its second click. */
  const [confirming, setConfirming] = useState<string | null>(null)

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
        setNotice(t('skills.readFailed'))
        setRead(true)
      })
    return () => {
      mounted = false
    }
  }, [reloadKey])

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
        if (mounted) setNotice(t('skills.openFailed'))
      })
    return () => {
      mounted = false
    }
  }, [selected])

  const visible = useMemo(() => filterSkills(rows, query), [rows, query])
  const state = saveState(selected, draft, saved)
  const now = Date.now()

  const [saving, runSave] = usePendingAction()
  const save = (): void => {
    if (selected === null || !state.canSave) return
    setNotice('')
    runSave(async () => {
      await window.aster.skills
        .save(selected.name, draft)
        .then((next) => {
          setSaved(draft)
          // The store tells us what it actually wrote; using its timestamp keeps the list honest.
          setRows((current) =>
            sortSkills(current.map((row) => (row.name === next.name ? { ...row, updatedAt: next.updatedAt, file: next.file } : row)))
          )
          setNotice(t('skills.saved'))
          // The file may now declare different inputs or a new description; only a re-read knows.
          setReloadKey((key) => key + 1)
        })
        .catch(() => setNotice(t('skills.saveFailed')))
    })
  }

  /** Running a skill is the composer's job: close this dialog so its card is visible. */
  const runSkill = (row: SkillRow): void => {
    useShell.getState().requestSkillRun({ skill: row.name })
    useShell.getState().setSettingsOpen(false)
    useShell.getState().setAgentOpen(true)
  }

  const deleteSkill = (row: SkillRow): void => {
    setNotice('')
    void window.aster.skills
      .remove(row.name)
      .then((removed) => {
        setConfirming(null)
        if (!removed) {
          setNotice(t('skills.deleteFailed'))
          return
        }
        setRows((current) => current.filter((entry) => entry.name !== row.name))
        if (selected?.name === row.name) {
          setSelected(null)
          setDraft('')
          setSaved(null)
        }
        setNotice(t('skills.deleted', { name: row.name }))
      })
      .catch(() => {
        setConfirming(null)
        setNotice(t('skills.deleteFailed'))
      })
  }

  return (
    <section className="skills-view" aria-label={t('skills.section')}>
      <div className="skills-tabs" role="tablist">
        <button
          aria-selected={tab === 'mine'}
          className={`skills-tab${tab === 'mine' ? ' active' : ''}`}
          onClick={() => setTab('mine')}
          role="tab"
          type="button"
        >
          {t('skills.tabMine')}
        </button>
        <button
          aria-selected={tab === 'market'}
          className={`skills-tab${tab === 'market' ? ' active' : ''}`}
          onClick={() => setTab('market')}
          role="tab"
          type="button"
        >
          {t('skills.tabMarket')}
        </button>
      </div>

      {tab === 'market' ? <SkillMarketView onLocalChange={() => setReloadKey((key) => key + 1)} /> : null}

      {tab === 'mine' ? <>
      <div className="skills-row">
        <input
          className="skills-input"
          value={query}
          placeholder={t('skills.filter')}
          onChange={(event) => setQuery(event.target.value)}
        />
      </div>

      {!read ? <p className="skills-status">{t('skills.reading')}</p> : null}
      {read && rows.length === 0 ? (
        <div className="skills-empty">
          <p>{t('skills.empty')}</p>
          <button className="skills-button" onClick={() => setTab('market')} type="button">
            {t('skills.browseMarket')}
          </button>
        </div>
      ) : null}
      {read && rows.length > 0 && visible.length === 0 ? <p className="skills-empty">{t('skills.noMatch')}</p> : null}

      <ul className="skills-list">
        {visible.map((row) => (
          <li className="skills-list-item" key={row.name}>
            <button
              type="button"
              className={selected?.name === row.name ? 'skills-item skills-item-active' : 'skills-item'}
              onClick={() => setSelected(row)}
            >
              <span className="skills-name">{row.name}</span>
              <span className="skills-age">{describeAge(row.updatedAt, now, t)}</span>
            </button>
            {confirming === row.name ? (
              <div className="skills-confirm" role="alert">
                <span>{t('skills.deleteConfirm', { name: row.name })}</span>
                <div className="skills-confirm-actions">
                  <button className="skills-action danger" onClick={() => deleteSkill(row)} type="button">
                    {t('skills.deleteYes')}
                  </button>
                  <button className="skills-action" onClick={() => setConfirming(null)} type="button">
                    {t('skills.cancel')}
                  </button>
                </div>
              </div>
            ) : (
              <div className="skills-item-actions">
                <button className="skills-action" onClick={() => runSkill(row)} type="button">
                  {t('skills.run')}
                </button>
                <button className="skills-action" onClick={() => setSelected(row)} type="button">
                  {t('skills.edit')}
                </button>
                <button className="skills-action danger" onClick={() => setConfirming(row.name)} type="button">
                  {t('skills.delete')}
                </button>
              </div>
            )}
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
            <button type="button" className="skills-button" disabled={!state.canSave || saving} onClick={save}>
              {t('skills.save')}
            </button>
            <span className="skills-status">
              {state.canSave
                ? ''
                : state.reason === 'unchanged'
                  ? t('skills.unchanged')
                  : state.reason === 'empty'
                    ? t('skills.emptyDraft')
                    : ''}
            </span>
          </div>
        </div>
      ) : null}

      {notice !== '' ? <p className="skills-status">{notice}</p> : null}
      </> : null}
    </section>
  )
}
