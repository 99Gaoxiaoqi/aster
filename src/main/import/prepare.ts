/**
 * Turn an import request into target profiles.
 *
 * The first source profile goes to Default; every later one gets a new profile named after it. Running
 * out of profile slots is a per-profile problem, not a failed run: the other profiles still import,
 * and this one's categories say skipped with the reason. The root owns the stores, the target builder
 * and the one profiles broadcast; they arrive through the door.
 */
import { DEFAULT_PROFILE_ID } from '../../shared/profiles'
import type { ImportRequest } from '../../shared/import'
import type { ImportProfileTarget, PreparedProfile } from './coordinator'
import { planTargetProfiles } from './run'
import type { ProfileStore } from '../profile-store'
import type { SpacesStore } from '../spaces-store'

export interface PrepareImportDeps {
  profiles: () => ProfileStore | null
  spaces: () => SpacesStore | null
  importTargetFor: (profileId: string, profileName: string, spaceId: string | null) => ImportProfileTarget
  broadcast: (event: unknown) => void
  profileState: () => {
    profiles: Array<{ id: string; name: string; createdAt: number; spaceCount: number }>
    defaultProfileId: string
  }
}

/** A new profile's name that does not collide with an existing one; the source's name is the input. */
const uniqueProfileName = (profiles: ProfileStore | null, base: string): string => {
  const used = new Set((profiles?.list() ?? []).map((profile) => profile.name))
  const trimmed = base.trim() || '导入'
  if (!used.has(trimmed)) return trimmed
  let number = 2
  while (used.has(`${trimmed} ${number}`)) number += 1
  return `${trimmed} ${number}`
}

export async function prepareImportProfiles(
  deps: PrepareImportDeps,
  request: ImportRequest
): Promise<PreparedProfile[]> {
  const profiles = deps.profiles()
  const spaces = deps.spaces()
  const plan = planTargetProfiles(request.profiles, DEFAULT_PROFILE_ID)
  const prepared: PreparedProfile[] = []
  let createdAny = false
  for (const [index, target] of plan.entries()) {
    const choice = request.profiles[index]
    if (choice === undefined) continue
    const categories = [...choice.categories]
    let profileId = target.targetProfileId ?? DEFAULT_PROFILE_ID
    let profileName = ''
    if (target.kind === 'create') {
      const base = target.profileName
      const pinned =
        choice.targetProfileId === undefined || profiles?.has(choice.targetProfileId) !== true
          ? undefined
          : profiles?.get(choice.targetProfileId)
      const existing =
        pinned ??
        profiles?.list().find((profile) => profile.id !== DEFAULT_PROFILE_ID && profile.name === base)
      const made = existing ?? profiles?.create(uniqueProfileName(profiles, base)) ?? null
      if (made === null) {
        prepared.push({
          entry: {
            sourceDir: target.sourceDir,
            targetProfileId: '',
            targetProfileName: base,
            categories
          },
          target: null,
          problem: '配置文件数量已到上限，这一份没有导入。'
        })
        continue
      }
      profileId = made.id
      profileName = made.name
      createdAny = createdAny || existing === undefined
    } else {
      profileName = profiles?.get(profileId)?.name ?? DEFAULT_PROFILE_ID
    }
    // A profile brought before keeps its first space: a retry fills the same place instead of adding a
    // second empty space next to it. Default has no dedicated import space, so its imported tabs go into
    // Default's first space (the one on screen when there is one).
    const existingSpace =
      profileId === DEFAULT_PROFILE_ID
        ? spaces?.state().spaces.find((space) => space.profileId === DEFAULT_PROFILE_ID)
        : spaces?.state().spaces.find((space) => space.profileId === profileId)
    const spaceId =
      existingSpace?.id ?? spaces?.create(profileName, 'sky', profileId).id ?? null
    prepared.push({
      entry: {
        sourceDir: target.sourceDir,
        targetProfileId: profileId,
        targetProfileName: profileName,
        categories
      },
      target: deps.importTargetFor(profileId, profileName, spaceId)
    })
  }
  if (createdAny) deps.broadcast({ type: 'profiles', profiles: deps.profileState().profiles })
  return prepared
}
