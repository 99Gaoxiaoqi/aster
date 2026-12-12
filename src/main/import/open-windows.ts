/**
 * Open source windows as this browser's tabs.
 *
 * Chrome's groups become this build's groups (names and colours kept), pinned tabs stay pinned, and
 * the selected tab is selected. The first source window reuses the window on screen when the profile
 * matches; every other one gets a window of its own, because a source window is a window. All tabs are
 * created for the target profile explicitly: a profile is a session, and a tab cannot change session
 * afterwards.
 *
 * The composition root owns window creation and the space's remembered tabs; both arrive through the
 * door so this file has no route back to the root.
 */
import type { BrowserManager } from '../browser-manager'
import { UNNAMED_GROUP, type GroupColorId } from '../../shared/user-groups'
import type { ArcSidebar } from './arc-sidebar'
import type { SessionWindow } from './snss'
import type { SpacesStore } from '../spaces-store'

export interface ImportWindow {
  readonly win: { show: () => void; focus: () => void }
  readonly browser: BrowserManager
}

export interface OpenSourceWindowsDeps {
  activeProfileId: () => string
  ensureRegularWindow: () => ImportWindow
  openRegularWindow: () => ImportWindow
  rememberImportedTabs: (spaceId: string, urls: readonly string[], activeAt: number) => void
  groupColors: readonly GroupColorId[]
}

export interface OpenArcSidebarDeps extends OpenSourceWindowsDeps {
  spaces: () => SpacesStore | null
  arcSpaceColours: readonly GroupColorId[]
}

export function openSourceWindows(
  deps: OpenSourceWindowsDeps,
  sourceWindows: readonly SessionWindow[],
  profileId: string,
  spaceId: string | null
): number {
  let opened = 0
  const spaceUrls: string[] = []
  let spaceActive = 0
  for (const [index, sourceWindow] of sourceWindows.entries()) {
    const reuse = index === 0 && profileId === deps.activeProfileId()
    const context = reuse ? deps.ensureRegularWindow() : deps.openRegularWindow()
    const groupIds = new Map<string, string>()
    const urls: string[] = []
    const tabIds: number[] = []
    for (const tab of sourceWindow.tabs) {
      let groupId = ''
      if (!tab.pinned && tab.group !== undefined) {
        const known = groupIds.get(tab.group.key)
        if (known !== undefined) groupId = known
        else {
          const made = context.browser.createGroup(
            tab.group.title || UNNAMED_GROUP,
            deps.groupColors[tab.group.colorIndex] ?? 'sky'
          )
          if (made !== null) {
            groupId = made.id
            groupIds.set(tab.group.key, made.id)
          }
        }
      }
      const created = context.browser.createTab(
        {
          url: tab.url,
          active: false,
          ...(tab.pinned ? { pinned: true } : {}),
          ...(groupId === '' ? {} : { groupId })
        },
        profileId
      )
      urls.push(created.url)
      tabIds.push(created.id)
    }
    const activeIndex = Math.min(Math.max(0, sourceWindow.activeIndex), Math.max(0, tabIds.length - 1))
    const activeTab = tabIds[activeIndex]
    if (activeTab !== undefined) context.browser.activate(activeTab)
    if (sourceWindow === sourceWindows[0]) spaceActive = spaceUrls.length + activeIndex
    spaceUrls.push(...urls)
    opened += tabIds.length
    if (!reuse) {
      context.win.show()
      context.win.focus()
    }
  }
  // One space holds every imported window's urls: remembering per window would leave only the last one.
  if (spaceId !== null && spaceUrls.length > 0) deps.rememberImportedTabs(spaceId, spaceUrls, spaceActive)
  return opened
}

/**
 * Arc's sidebar as spaces: each space's pinned tabs above the divider stay pinned, its Today tabs open
 * below, and the Favorites every space shares open pinned in the first one. The first space reuses the
 * target profile's space when the import made one; the rest become spaces of the same profile.
 */
export function openArcSidebar(
  deps: OpenArcSidebarDeps,
  sidebar: ArcSidebar,
  profileId: string,
  spaceId: string | null
): number {
  const spaces = deps.spaces()
  const context = profileId === deps.activeProfileId() ? deps.ensureRegularWindow() : deps.openRegularWindow()
  const arcSpaces = sidebar.spaces.length > 0
    ? sidebar.spaces
    : [{ name: 'Arc', pinned: [], today: sidebar.favorites }]
  let opened = 0
  for (const [index, arcSpace] of arcSpaces.entries()) {
    const made =
      index === 0 && spaceId !== null
        ? { id: spaceId, name: '' }
        : spaces?.create(
            arcSpace.name || `空间 ${index + 1}`,
            deps.arcSpaceColours[index % deps.arcSpaceColours.length] ?? 'sky',
            profileId
          )
    const urls: string[] = []
    const pinned = index === 0 ? [...sidebar.favorites, ...arcSpace.pinned] : arcSpace.pinned
    for (const tab of pinned) {
      const created = context.browser.createTab({ url: tab.url, active: false, pinned: true }, profileId)
      urls.push(created.url)
      opened += 1
    }
    for (const tab of arcSpace.today) {
      const created = context.browser.createTab({ url: tab.url, active: false }, profileId)
      urls.push(created.url)
      opened += 1
    }
    const madeId = made === undefined || made === null ? null : made.id
    if (madeId !== null && urls.length > 0) deps.rememberImportedTabs(madeId, urls, 0)
  }
  if (profileId !== deps.activeProfileId()) {
    context.win.show()
    context.win.focus()
  }
  return opened
}
