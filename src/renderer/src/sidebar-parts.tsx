import type { TabInfo } from '../../shared/types'
import { tabLabel } from './tab-label'
import type { TabGroupInfo } from '../../shared/types'
import { groupColorCss } from '../../shared/user-groups'
import { useShell } from './store'
import { useState } from 'react'
import type { GroupColorId } from '../../shared/user-groups'
import { DEFAULT_GROUP_COLOR } from '../../shared/user-groups'
import { useExitWhenClosed } from './use-exit-presence'
import { useRef } from 'react'
import { useEffect } from 'react'
import { useTranslate } from './use-i18n'
import { GROUP_COLORS } from '../../shared/user-groups'
function PinnedTile({ tab, active, selected, onActivate, onClose, onMenu, onDragStart, onDragOver, onDrop, onDragEnd, dragging, dropTarget }: {
  tab: TabInfo
  active: boolean
  selected: boolean
  onActivate: (event: React.MouseEvent) => void
  onClose: () => void
  onMenu: (event: React.MouseEvent, tab: TabInfo) => void
  onDragStart: () => void
  onDragOver: (event: React.DragEvent) => void
  onDrop: (event: React.DragEvent) => void
  onDragEnd: () => void
  dragging: boolean
  dropTarget: boolean
}) {
  const t = useTranslate()
  const label = tabLabel(tab, t) || t('chrome.tabFallback')
  const initial = Array.from(label.trim())[0] ?? '?'
  return (
    <button
      type="button"
      className={`pinned-tile${active ? ' active' : ''}${selected ? ' selected' : ''}${dragging ? ' dragging' : ''}${dropTarget ? ' drop-target' : ''}`}
      title={`${label}\n${tab.displayUrl}`}
      aria-label={label}
      draggable
      onClick={onActivate}
      onAuxClick={(event) => {
        if (event.button === 1) onClose()
      }}
      onContextMenu={(event) => onMenu(event, tab)}
      onDragStart={(event) => {
        event.dataTransfer.effectAllowed = 'move'
        event.dataTransfer.setData('text/plain', String(tab.id))
        onDragStart()
      }}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
    >
      <span className="pinned-icon">
        <span className="pinned-initial">{initial}</span>
        {tab.favicon === undefined ? null : (
          <img
            alt=""
            className="pinned-favicon"
            key={tab.favicon}
            src={tab.favicon}
            onError={(event) => {
              event.currentTarget.style.display = 'none'
            }}
          />
        )}
      </span>
      <span className="pinned-dot" style={{ backgroundColor: tab.color }} />
    </button>
  )
}

function GroupHeader({ group, count, onToggle, onMenu, onDragOver, onDrop, dropTarget }: {
  group: TabGroupInfo
  count: number
  onToggle: () => void
  onMenu: (event: React.MouseEvent) => void
  onDragOver: (event: React.DragEvent) => void
  onDrop: (event: React.DragEvent) => void
  dropTarget: boolean
}) {
  return (
    <div
      className={`group-head${dropTarget ? ' drop-target' : ''}`}
      onContextMenu={onMenu}
      onDragOver={onDragOver}
      onDrop={onDrop}
    >
      <button type="button" className="group-toggle" onClick={onToggle} aria-expanded={!group.collapsed}>
        <span className="group-dot" style={{ backgroundColor: groupColorCss(group.color) }} />
        <span className="group-name">{group.name}</span>
        <span className="group-count">{count}</span>
        <span className="group-chevron">{group.collapsed ? '\u25B8' : '\u25BE'}</span>
      </button>
    </div>
  )
}

/**
 * The three inline panels the group actions open: create/rename, pick a colour, pick a destination group.
 *
 * They live in the sidebar rather than as dialogs because the page is a native view drawn above the DOM:
 * a small overlay over the tab strip is visible, a modal over the page needs the whole page hidden. The
 * open state is in the store so the action dispatcher - which cannot see this component - can start one.
 */
function GroupPanels() {
  const t = useTranslate()
  const groups = useShell((state) => state.groups)
  const groupEdit = useShell((state) => state.groupEdit)
  const setGroupEdit = useShell((state) => state.setGroupEdit)
  const moveTabTarget = useShell((state) => state.moveTabTarget)
  const setMoveTabTarget = useShell((state) => state.setMoveTabTarget)
  const recolorGroupId = useShell((state) => state.recolorGroupId)
  const setRecolorGroupId = useShell((state) => state.setRecolorGroupId)
  const [name, setName] = useState('')
  const [color, setColor] = useState<GroupColorId>(DEFAULT_GROUP_COLOR)

  // Three inline panels, three flags. Each one closes by clearing its flag (submit, cancel, a pick),
  // and the hooks keep the panel mounted for the 80ms fade instead of folding it away mid-click.
  const editPanel = useExitWhenClosed<HTMLFormElement>(groupEdit !== null, () => setGroupEdit(null), 80)
  const colorPanel = useExitWhenClosed<HTMLDivElement>(recolorGroupId !== null, () => setRecolorGroupId(null), 80)
  const movePanel = useExitWhenClosed<HTMLDivElement>(moveTabTarget !== null, () => setMoveTabTarget(null), 80)
  // The store clears the panel's data the moment its close runs, but the leaving DOM still has one
  // fade to play; the last non-null value keeps that frame alive until `mounted` drops it.
  const lastGroupEdit = useRef(groupEdit)
  if (groupEdit !== null) lastGroupEdit.current = groupEdit
  const lastRecolorId = useRef(recolorGroupId)
  if (recolorGroupId !== null) lastRecolorId.current = recolorGroupId
  const lastMoveTarget = useRef(moveTabTarget)
  if (moveTabTarget !== null) lastMoveTarget.current = moveTabTarget
  // Inside a leaving panel these refs are the closed snapshot; the guards below read them instead of
  // the (already cleared) store value.
  const editData = (editPanel.leaving ? lastGroupEdit.current : groupEdit) ?? lastGroupEdit.current
  const recolorId = colorPanel.leaving ? lastRecolorId.current : recolorGroupId
  const moveTarget = movePanel.leaving ? lastMoveTarget.current : moveTabTarget

  // Seed the form when it opens, and again if the group's current name arrives from a push underneath it.
  useEffect(() => {
    if (groupEdit === null) return
    setName(groupEdit.kind === 'rename' ? groups.find((group) => group.id === groupEdit.groupId)?.name ?? '' : '')
    if (editData !== null && editData.kind === 'create') setColor(DEFAULT_GROUP_COLOR)
  }, [groupEdit, groups])

  const submit = (event: React.FormEvent): void => {
    event.preventDefault()
    const edit = groupEdit
    const clean = name.trim()
    if (edit === null || clean === '') return
    if (edit.kind === 'create') {
      void window.aster.groups.create(clean, color).then((group) => {
        // "New group and move this tab here" is one intent from the menu, so the move follows the
        // create rather than making the user open the picker again after naming the group.
        if (group !== null && edit.moveTabId !== undefined) {
          void window.aster.tabs.move(edit.moveTabId, { pinned: false, groupId: group.id, beforeId: null })
        }
        editPanel.requestExit()
      })
      return
    }
    void window.aster.groups.rename(edit.groupId, clean).then(() => editPanel.requestExit())
  }

  const moveTo = (groupId: string | null): void => {
    if (moveTabTarget === null) return
    void window.aster.tabs.move(moveTabTarget, { pinned: false, groupId, beforeId: null })
    movePanel.requestExit()
  }

  if (!editPanel.mounted && !movePanel.mounted && !colorPanel.mounted) return null

  return (
    <div className="group-panels">
      {editPanel.mounted && editData !== null ? (
        <form
          className={`group-editor${editPanel.leaving ? ' leaving' : ''}`} inert={editPanel.leaving || undefined}
          onAnimationEnd={editPanel.onAnimationEnd}
          onSubmit={submit}
        >
          <div className="group-editor-title">{editData.kind === 'create' ? t('chrome.groupCreateTitle') : t('chrome.groupRenameTitle')}</div>
          <input
            autoFocus
            className="group-editor-input"
            maxLength={40}
            placeholder={t('chrome.groupNamePlaceholder')}
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          {editData.kind === 'create' ? (
            <div className="group-swatches" role="group" aria-label={t('chrome.groupColor')}>
              {GROUP_COLORS.map((entry) => (
                <button
                  key={entry.id}
                  type="button"
                  className={`group-swatch${entry.id === color ? ' active' : ''}`}
                  style={{ backgroundColor: groupColorCss(entry.id) }}
                  aria-label={entry.label}
                  title={entry.label}
                  onClick={() => setColor(entry.id)}
                />
              ))}
            </div>
          ) : null}
          <div className="group-editor-actions">
            <button
              type="submit"
              className="group-editor-save"
              data-disabled-reason={name.trim() === '' ? t('chrome.groupNameRequired') : undefined}
              disabled={name.trim() === ''}
            >
              {t('chrome.save')}
            </button>
            <button type="button" className="group-editor-cancel" onClick={() => editPanel.requestExit()}>
              {t('chrome.cancel')}
            </button>
          </div>
        </form>
      ) : null}

      {colorPanel.mounted && recolorId !== null ? (
        <div
          className={`group-editor${colorPanel.leaving ? ' leaving' : ''}`} inert={colorPanel.leaving || undefined}
          onAnimationEnd={colorPanel.onAnimationEnd}
        >
          <div className="group-editor-title">{t('chrome.groupColor')}</div>
          <div className="group-swatches" role="group" aria-label={t('chrome.groupColor')}>
            {GROUP_COLORS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                className={`group-swatch${groups.find((group) => group.id === recolorId)?.color === entry.id ? ' active' : ''}`}
                style={{ backgroundColor: groupColorCss(entry.id) }}
                aria-label={entry.label}
                title={entry.label}
                onClick={() => {
                  void window.aster.groups.setColor(recolorId, entry.id)
                  colorPanel.requestExit()
                }}
              />
            ))}
          </div>
          <div className="group-editor-actions">
            <button type="button" className="group-editor-cancel" onClick={() => colorPanel.requestExit()}>
              {t('chrome.cancel')}
            </button>
          </div>
        </div>
      ) : null}

      {movePanel.mounted && moveTarget !== null ? (
        <div
          aria-label={t('chrome.moveToGroup')}
          className={`group-editor${movePanel.leaving ? ' leaving' : ''}`} inert={movePanel.leaving || undefined}
          onAnimationEnd={movePanel.onAnimationEnd}
          role="menu"
        >
          <div className="group-editor-title">{t('chrome.moveToGroup')}</div>
          <button type="button" className="group-choice" onClick={() => moveTo(null)}>
            {t('chrome.ungrouped')}
          </button>
          {groups.map((group) => (
            <button key={group.id} type="button" className="group-choice" onClick={() => moveTo(group.id)}>
              <span className="group-dot" style={{ backgroundColor: groupColorCss(group.color) }} />
              {group.name}
            </button>
          ))}
          <button
            type="button"
            className="group-choice"
            onClick={() => {
              const tabId = moveTarget
              setMoveTabTarget(null)
              setGroupEdit({ kind: 'create', moveTabId: tabId })
            }}
          >
            {t('chrome.newGroupEllipsis')}
          </button>
          <button type="button" className="group-editor-cancel" onClick={() => movePanel.requestExit()}>
            {t('chrome.cancel')}
          </button>
        </div>
      ) : null}
    </div>
  )
}


export { GroupHeader, GroupPanels, PinnedTile }
