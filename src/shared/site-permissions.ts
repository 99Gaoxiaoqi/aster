/**
 * Site permissions: what a web page is allowed to ask this machine for.
 *
 * Until this file existed, nothing answered the question - Electron's default is permissive for a few
 * kinds and silent for the rest, which means a page could open the microphone and record without a
 * single pixel changing. That is the failure this module is about: not "the prompt is ugly", but "there
 * was no prompt".
 *
 * Three rules:
 *
 *   Deny is the default, and it is written down. A kind with no stored decision is refused unless the
 *   person said yes at the time - and "at the time" is not remembered unless they said to remember it.
 *
 *   Decisions are per origin and per kind. "example.com may use the microphone" is not "example.com may
 *   read the clipboard", and it is not "any subdomain may".
 *
 *   A decision that cannot be read is not a decision. The file is parsed entry by entry, so one hand-
 *   edited line cannot take the rest down with it - and an unrecognised kind is dropped rather than
 *   guessed at.
 */

/** The kinds this browser asks about. Electron's `PermissionType` values, narrowed to what we show. */
export const SITE_PERMISSIONS = ['media', 'geolocation', 'notifications', 'clipboard-read', 'midi', 'pointerLock'] as const

export type SitePermission = (typeof SITE_PERMISSIONS)[number]

export interface SitePermissionCopy {
  readonly title: string
  /** What saying yes means, in the person's terms. */
  readonly cost: string
}

export const SITE_PERMISSION_COPY: Record<SitePermission, SitePermissionCopy> = {
  media: { title: '摄像头与麦克风', cost: '这个网站可以听到、看到你' },
  geolocation: { title: '位置', cost: '这个网站能知道你大概在哪' },
  notifications: { title: '通知', cost: '这个网站能在你桌面上弹消息' },
  'clipboard-read': { title: '读取剪贴板', cost: '这个网站能读你复制过的内容' },
  midi: { title: 'MIDI 设备', cost: '这个网站能连你的乐器设备' },
  pointerLock: { title: '锁定鼠标', cost: '这个网站能让鼠标消失并用它控制页面' }
}

export interface SitePermissionDecision {
  readonly origin: string
  readonly permission: SitePermission
  readonly allowed: boolean
  readonly updatedAt: number
}

/**
 * The origin, in the form decisions are keyed by.
 *
 * `null` for anything that is not http(s): `aster://` pages are ours, and a decision about a page this
 * app serves is a decision about this app.
 */
export const originOf = (url: string): string | null => {
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null
    return parsed.origin
  } catch {
    return null
  }
}

/** Electron reports more kinds than we show; anything unmapped is refused rather than waved through. */
export const mapPermission = (electronPermission: string): SitePermission | null => {
  const known = SITE_PERMISSIONS as readonly string[]
  return known.includes(electronPermission) ? (electronPermission as SitePermission) : null
}

export const decisionFor = (
  decisions: readonly SitePermissionDecision[],
  origin: string,
  permission: SitePermission
): boolean | null => {
  const hit = decisions.find((decision) => decision.origin === origin && decision.permission === permission)
  return hit === undefined ? null : hit.allowed
}

/** Read a stored file into decisions, dropping anything unreadable rather than trusting it. */
export const sanitizeDecisions = (raw: unknown): SitePermissionDecision[] => {
  if (raw === null || typeof raw !== 'object') return []
  const list = (raw as { decisions?: unknown }).decisions
  if (!Array.isArray(list)) return []

  const out: SitePermissionDecision[] = []
  for (const entry of list) {
    if (entry === null || typeof entry !== 'object') continue
    const candidate = entry as Record<string, unknown>
    if (typeof candidate.origin !== 'string' || candidate.origin.trim() === '') continue
    if (typeof candidate.permission !== 'string') continue
    if (!(SITE_PERMISSIONS as readonly string[]).includes(candidate.permission)) continue
    if (typeof candidate.allowed !== 'boolean') continue
    out.push({
      origin: candidate.origin.trim(),
      permission: candidate.permission as SitePermission,
      allowed: candidate.allowed,
      updatedAt: typeof candidate.updatedAt === 'number' ? candidate.updatedAt : 0
    })
  }
  return out
}

/** Setting one decision: replace what that origin already had for that kind. */
export const withDecision = (
  decisions: readonly SitePermissionDecision[],
  next: SitePermissionDecision
): SitePermissionDecision[] => [
  ...decisions.filter((decision) => !(decision.origin === next.origin && decision.permission === next.permission)),
  next
]

/** The sentence a person reads before answering. Includes the origin, so the question is unambiguous. */
export const requestText = (origin: string, permission: SitePermission): string =>
  `${origin} 想要${SITE_PERMISSION_COPY[permission].title}。\n\n允许之后，${SITE_PERMISSION_COPY[permission].cost}。`

/** The sentence the settings page shows for a stored decision. */
export const decisionText = (decision: SitePermissionDecision): string =>
  `${decision.origin}｜${SITE_PERMISSION_COPY[decision.permission].title}｜${decision.allowed ? '允许' : '拒绝'}`
