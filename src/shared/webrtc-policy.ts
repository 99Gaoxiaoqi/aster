export const WEBRTC_POLICIES = ['default', 'default_public_interface_only', 'disable_non_proxied_udp'] as const

export type WebRtcPolicy = (typeof WEBRTC_POLICIES)[number]

export const DEFAULT_WEBRTC_POLICY: WebRtcPolicy = 'default'

export const isWebRtcPolicy = (value: unknown): value is WebRtcPolicy =>
  typeof value === 'string' && (WEBRTC_POLICIES as readonly string[]).includes(value)

export const sanitizeWebRtcPolicy = (value: unknown): WebRtcPolicy =>
  isWebRtcPolicy(value) ? value : DEFAULT_WEBRTC_POLICY

export interface WebRtcPolicyTarget {
  isDestroyed(): boolean
  setWebRTCIPHandlingPolicy(policy: WebRtcPolicy): void
}

/** Apply one policy to an existing webContents; destroyed targets are ignored. */
export const applyWebRtcPolicyTo = (target: WebRtcPolicyTarget, policy: WebRtcPolicy): boolean => {
  if (target.isDestroyed()) return false
  target.setWebRTCIPHandlingPolicy(policy)
  return true
}

/** Apply one policy to every live webContents in a list. Returns the number updated. */
export const applyWebRtcPolicy = (targets: readonly WebRtcPolicyTarget[], policy: WebRtcPolicy): number => {
  let updated = 0
  for (const target of targets) {
    if (applyWebRtcPolicyTo(target, policy)) updated += 1
  }
  return updated
}
