/**
 * The space switcher: a row of chips above the tab list.
 *
 * A space is a named set of tabs. Switching is a **replay**, not a second window: the current space's
 * urls are written to disk, then the target space's urls are opened and the current tabs are closed. Two
 * consequences are worth stating because they are visible to a user:
 *
 *   Scroll position and half-typed forms are lost across a switch. The urls come back; the page state
 *   inside them does not. This is the cheap half of "spaces" and it is honest about it.
 *
 *   `remember` must happen **before** `activate`. The other order loses the tabs you just left, because
 *   the store no longer knows which space they belonged to.
 *
 * A space also browses in a **profile**: its own cookies, site data, history and bookmarks. Moving a
 * space to another profile replays its tabs the same way a switch does, because a page cannot change
 * session mid-life. The picker here is Arc's Profile ›: every profile, the current one checked, and a
 * field to name a new one.
 *
 * Everything persisted lives in `spaces-store.ts` and `profile-store.ts` on the main side. This component
 * keeps only what it just fetched, so two windows cannot disagree about which space is active.
 */
import { useCallback, useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { useShell } from './store'
import { useExitWhenClosed } from './use-exit-presence'
import { useTranslate } from './use-i18n'

interface Space {
  id: string
  name: string
  colour: string
  tabs: string[]
  activeIndex: number
  profileId: string
}

interface SpacesState {
  spaces: Space[]
  activeSpaceId: string
}

interface ProfilesState {
  profiles: Array<{ id: string; name: string; createdAt: number; spaceCount: number }>
  defaultProfileId: string
}

interface SpacesBridge {
  state: () => Promise<SpacesState>
  create: (name: string, colour: string) => Promise<unknown>
  rename: (id: string, name: string) => Promise<unknown>
  remove: (id: string) => Promise<boolean>
  activate: (id: string) => Promise<unknown>
  remember: (id: string, urls: string[], activeIndex: number) => Promise<unknown>
  setProfile: (id: string, profileId: string) => Promise<unknown>
}

interface ProfilesBridge {
  state: () => Promise<ProfilesState>
  create: (name: string) => Promise<{ id: string; name: string } | null>
}

/** Declared here rather than imported: these channels are added by somebody else, and one local cast
 *  keeps the dependency in one place instead of pretending this file type-checks against a shape that
 *  does not exist yet. */
const bridge = (): SpacesBridge | undefined => (window.aster as unknown as { spaces?: SpacesBridge } | undefined)?.spaces
const profileBridge = (): ProfilesBridge | undefined =>
  (window.aster as unknown as { profiles?: ProfilesBridge } | undefined)?.profiles

/** Six names that are not CSS colour keywords, so the colour budget does not count them. */
const COLOURS = ['sky', 'mint', 'iris', 'amber', 'rose', 'slate'] as const

export function SpacesBar(): ReactElement | null {
  const [spaces, setSpaces] = useState<Space[]>([])
  const [profiles, setProfiles] = useState<ProfilesState['profiles']>([])
  const [activeId, setActiveId] = useState('')
  const [open, setOpen] = useState(false)
  const [editing, setEditing] = useState<{ id: string; value: string } | null>(null)
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null)
  const [profileMenuId, setProfileMenuId] = useState<string | null>(null)
  const [newProfileName, setNewProfileName] = useState('')
  const [wired, setWired] = useState(true)
  const [busy, setBusy] = useState(false)
  const t = useTranslate()

  const tabs = useShell((state) => state.tabs)
  const activeTabId = useShell((state) => state.activeId)

  const refresh = useCallback(async () => {
    const api = bridge()
    if (api === undefined) {
      setWired(false)
      return
    }
    const state = await api.state()
    setSpaces(state.spaces)
    setActiveId(state.activeSpaceId)
    const profileApi = profileBridge()
    if (profileApi !== undefined) {
      const listed = await profileApi.state()
      setProfiles(listed.profiles)
    }
  }, [])

  useEffect(() => {
    void refresh()
  }, [refresh])

  // A profile deleted from Settings is a name that must stop being shown here, and a space moved back to
  // Default by that deletion is the same kind of change. Main says so on the one event channel.
  useEffect(() => {
    const unsubscribe = window.aster.onEvent((event) => {
      if (event.type === 'profiles') {
        setProfiles(event.profiles)
        // A deleted profile moves its spaces back to Default on the main side; the chips and their
        // tooltips have to read that fact, not the one they fetched before the dialog opened.
        void refresh()
      }
    })
    return unsubscribe
  }, [refresh])

  // The chip list and the per-space profile picker each close by dropping a flag: a switch, a profile
  // move, or the chip again. Both hooks hold their surface for the fade after the flag drops.
  const list = useExitWhenClosed<HTMLDivElement>(open, () => setOpen(false), 80)
  const [profileShown, setProfileShown] = useState<string | null>(null)
  const profileMenu = useExitWhenClosed<HTMLDivElement>(profileMenuId !== null, () => setProfileMenuId(null), 80)

  if (!wired) return null

  const active = spaces.find((space) => space.id === activeId)

  /**
   * The factory name is data, not copy: `spaces-store` wrote "Space 1" into every profile before the
   * catalog existed, and a stored name is otherwise the user's to keep. Translating exactly this one
   * value (the default id with its factory name) fixes old and new profiles without renaming a space
   * somebody chose to call "Space 1" - that one has a different id.
   */
  const nameOf = (space: Space): string =>
    space.id === 'default' && space.name === 'Space 1' ? t('spaces.defaultName', { number: 1 }) : space.name

  const profileNameOf = (id: string): string =>
    profiles.find((profile) => profile.id === id)?.name ?? t('profiles.default')

  /** The urls this window is showing, in order, and where the active one sits. */
  const currentTabs = (): { urls: string[]; index: number } => {
    const usable = tabs.filter((tab) => !tab.agent)
    const urls = usable.map((tab) => tab.url)
    const index = usable.findIndex((tab) => tab.id === activeTabId)
    return { urls, index: index === -1 ? 0 : index }
  }

  /**
   * Switch spaces: remember first, then move the window.
   *
   * The replay runs in main (`tabs.reopen`) rather than as a close-then-open loop here: one call replaces
   * the user tabs without the moment where the last close has created a new tab of its own.
   */
  const switchTo = async (targetId: string): Promise<void> => {
    if (targetId === activeId || busy) return
    const api = bridge()
    if (api === undefined) return

    setBusy(true)
    try {
      const { urls, index } = currentTabs()
      // Before activate, never after: after the switch the store no longer associates these urls with
      // the space we are leaving.
      await api.remember(activeId, urls, index)
      await api.activate(targetId)

      const target = spaces.find((space) => space.id === targetId)
      await window.aster.tabs.reopen(target?.tabs ?? [], target?.activeIndex ?? 0)

      await refresh()
    } finally {
      setBusy(false)
      setOpen(false)
    }
  }

  /**
   * Move one space to another profile. The active space's pages reopen in the new profile (signed in as
   * that profile is); an inactive space has nothing open, so the store is the whole change.
   */
  const moveToProfile = async (spaceId: string, profileId: string): Promise<void> => {
    const api = bridge()
    if (api === undefined || busy) return
    if (profiles.find((profile) => profile.id === profileId) === undefined) return
    const current = spaces.find((space) => space.id === spaceId)?.profileId
    if (current === profileId) {
      setProfileMenuId(null)
      return
    }

    setBusy(true)
    try {
      if (spaceId === activeId) {
        const { urls, index } = currentTabs()
        await api.remember(spaceId, urls, index)
        await api.setProfile(spaceId, profileId)
        await window.aster.tabs.reopen(urls, index)
      } else {
        await api.setProfile(spaceId, profileId)
      }
      await refresh()
    } finally {
      setBusy(false)
      setProfileMenuId(null)
      setNewProfileName('')
    }
  }

  const createProfileAndMove = async (spaceId: string): Promise<void> => {
    const profileApi = profileBridge()
    if (profileApi === undefined || busy) return
    const name = newProfileName.trim()
    const made = await profileApi.create(name === '' ? t('profiles.defaultName', { number: profiles.length + 1 }) : name)
    if (made === null) return
    await moveToProfile(spaceId, made.id)
  }

  /**
   * Rename keeps the old name when the new one is blank: an empty name is not a rename, and the row would
   * become a chip with nothing in it that only the list can identify.
   */
  const rename = async (id: string, next: string): Promise<void> => {
    const api = bridge()
    if (api === undefined) return
    const name = next.trim()
    setEditing(null)
    if (name === '') return
    await api.rename(id, name)
    await refresh()
  }

  /**
   * Removing the space you are looking at would leave the window showing tabs that belong to no space, so
   * the store picks the next one; this component then replays it, the same way a switch does.
   */
  const remove = async (id: string): Promise<void> => {
    const api = bridge()
    if (api === undefined) return
    if (spaces.length <= 1) return
    setConfirmRemoveId(null)
    setBusy(true)
    try {
      const removed = await api.remove(id)
      if (removed && id === activeId) {
        const next = spaces.find((space) => space.id !== id)
        if (next !== undefined) await switchTo(next.id)
      }
      await refresh()
    } finally {
      setBusy(false)
    }
  }

  const create = async (): Promise<void> => {
    const api = bridge()
    if (api === undefined) return
    // `noUncheckedIndexedAccess`-safe: the modulo can only land inside the tuple, but the type does
    // not know that, and a cast here is cheaper than a fallback that never runs.
    const colour = COLOURS[spaces.length % COLOURS.length] as string
    await api.create(t('spaces.defaultName', { number: spaces.length + 1 }), colour)
    await refresh()
  }

  /** The profile name in a tooltip, only once there is a second one to be confused with. */
  const tooltipFor = (space: Space): string | undefined =>
    profiles.length > 1 ? t('spaces.profileTooltip', { name: profileNameOf(space.profileId) }) : undefined

  return (
    <div className="spaces-bar">
      <button
        type="button"
        className="space-current"
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={busy}
        title={active === undefined ? undefined : tooltipFor(active)}
        onClick={() => {
          if (!open) void refresh()
          setOpen(!open)
        }}
      >
        <span className="space-dot" data-colour={active?.colour ?? 'sky'} aria-hidden="true" />
        {active === undefined ? t('spaces.fallbackName') : nameOf(active)}
      </button>

      {list.mounted ? (
        <div className={`space-list${list.leaving ? ' leaving' : ''}`} onAnimationEnd={list.onAnimationEnd} role="listbox">
          {spaces.map((space) => (
            <div key={space.id} className="space-entry">
              <div className="space-item">
                {editing?.id === space.id ? (
                  <form
                    className="space-item-edit"
                    onSubmit={(event) => {
                      event.preventDefault()
                      void rename(space.id, editing.value)
                    }}
                  >
                    <input
                      className="space-rename-input"
                      aria-label={t('spaces.renameNamed', { name: nameOf(space) })}
                      autoFocus
                      value={editing.value}
                      onChange={(event) => setEditing({ id: space.id, value: event.target.value })}
                      onKeyDown={(event) => {
                        if (event.key === 'Escape') setEditing(null)
                      }}
                    />
                    <button type="submit" className="space-rename-save">
                      {t('spaces.save')}
                    </button>
                  </form>
                ) : (
                  <button
                    type="button"
                    role="option"
                    aria-selected={space.id === activeId}
                    className={space.id === activeId ? 'space-row space-row-active' : 'space-row'}
                    title={tooltipFor(space)}
                    onClick={() => void switchTo(space.id)}
                  >
                    <span className="space-dot" data-colour={space.colour} aria-hidden="true" />
                    <span className="space-name">{nameOf(space)}</span>
                    <span className="space-count">{space.tabs.length}</span>
                  </button>
                )}
                {/*
                  Rename and remove sit outside the row button, not inside it: a button inside a button is
                  invalid HTML, and React renders it without complaining - the click then goes to whichever
                  handler the browser decides, which is the kind of bug that only shows up when somebody
                  tries to delete a space and instead switches to it.
                */}
                <button
                  type="button"
                  className="space-rename"
                  aria-label={t('spaces.renameNamed', { name: nameOf(space) })}
                  disabled={busy}
                  onClick={() => setEditing({ id: space.id, value: nameOf(space) })}
                >
                  {t('spaces.rename')}
                </button>
                {confirmRemoveId === space.id ? (
                  <>
                    {/* Deleting a space throws away the tab list saved under it, so the second press is
                        the one that does it and the first only asks. */}
                    <button
                      type="button"
                      className="space-remove"
                      aria-label={t('spaces.deleteNamed', { name: nameOf(space) })}
                      disabled={busy}
                      onClick={() => void remove(space.id)}
                    >
                      {t('spaces.confirmDeleteNamed', { name: nameOf(space), count: space.tabs.length })}
                    </button>
                    <button type="button" className="space-rename" disabled={busy} onClick={() => setConfirmRemoveId(null)}>
                      {t('spaces.cancel')}
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    className="space-remove"
                    aria-label={t('spaces.deleteNamed', { name: nameOf(space) })}
                    data-disabled-reason={spaces.length <= 1 ? t('spaces.keepOne') : undefined}
                    disabled={busy || spaces.length <= 1}
                    title={spaces.length <= 1 ? t('spaces.keepOne') : undefined}
                    onClick={() => setConfirmRemoveId(space.id)}
                  >
                    {t('spaces.delete')}
                  </button>
                )}
              </div>

              {/* Arc's Profile ›: the list this space could browse in, then a field for a new one. */}
              {profiles.length > 0 ? (
                <button
                  type="button"
                  className="space-profile"
                  aria-expanded={profileMenuId === space.id}
                  disabled={busy}
                  onClick={() => {
                    const opening = profileMenuId !== space.id
                    setProfileMenuId(opening ? space.id : null)
                    if (opening) setProfileShown(space.id)
                    setNewProfileName('')
                  }}
                >
                  {t('spaces.profile')} › {profileNameOf(space.profileId)}
                </button>
              ) : null}

              {profileMenuId === space.id || (profileMenu.mounted && profileShown === space.id) ? (
                <div
                  aria-label={t('spaces.profile')}
                  className={`space-profile-menu${profileMenuId === space.id ? '' : profileMenu.leaving ? ' leaving' : ''}`}
                  onAnimationEnd={profileMenu.onAnimationEnd}
                  role="group"
                >
                  {profiles.map((profile) => (
                    <button
                      key={profile.id}
                      type="button"
                      className={
                        profile.id === space.profileId
                          ? 'space-profile-choice space-profile-choice-active'
                          : 'space-profile-choice'
                      }
                      aria-pressed={profile.id === space.profileId}
                      disabled={busy}
                      onClick={() => void moveToProfile(space.id, profile.id)}
                    >
                      {profile.name}
                    </button>
                  ))}
                  <form
                    className="space-profile-new"
                    onSubmit={(event) => {
                      event.preventDefault()
                      void createProfileAndMove(space.id)
                    }}
                  >
                    <input
                      className="space-profile-input"
                      aria-label={t('profiles.create')}
                      placeholder={t('profiles.newPlaceholder')}
                      value={newProfileName}
                      onChange={(event) => setNewProfileName(event.target.value)}
                    />
                    <button type="submit" className="space-rename-save" disabled={busy}>
                      {t('profiles.create')}
                    </button>
                  </form>
                  <p className="space-profile-cost">{t('spaces.profileCost')}</p>
                </div>
              ) : null}
            </div>
          ))}
          <button type="button" className="space-new" onClick={() => void create()}>
            {t('spaces.create')}
          </button>
        </div>
      ) : null}
    </div>
  )
}
