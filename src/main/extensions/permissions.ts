/**
 * What an extension says it may do, read off its manifest - as data, before it is installed.
 *
 * Chrome shows this list before anything is added, and the point of showing it is that the decision
 * is made with the list in view. Two rules keep that honest:
 *
 *   - Every API permission the manifest names is in `permissions`, even one this build has no
 *     sentence for. The renderer falls back to the id, so a new permission cannot be invisible.
 *   - Site access is separate from API access, because they are separate grants in Chrome and
 *     because "read and change all your data on all websites" is the sentence people actually read.
 */
/**
 * What a manifest has to say, and nothing more: the two permission lists and content-script matches.
 *
 * Narrower than a manifest on purpose - Chrome's own `runtime.Manifest` is assignable to this even
 * though its `icons` and other fields are typed differently, and a wider type here would invite a cast
 * that hides a real mismatch.
 */
export interface CapabilitySource {
  permissions?: readonly string[] | undefined
  host_permissions?: readonly string[] | undefined
  content_scripts?: ReadonlyArray<{ matches?: readonly string[] | undefined }> | undefined
}

export interface ManifestCapabilities {
  /** API permission ids, in manifest order, duplicates dropped. */
  permissions: string[]
  /** Homepage/host patterns the extension can reach; `['<all_urls>']` when it can reach everything. */
  sites: string[]
}

const isSitePattern = (permission: string): boolean => /:\/\//.test(permission) || permission === '<all_urls>'

/** The capabilities a manifest declares. Never throws: a hand-edited manifest is data, not code. */
export const manifestCapabilities = (manifest: CapabilitySource): ManifestCapabilities => {
  const permissions: string[] = []
  for (const permission of manifest.permissions ?? []) {
    if (typeof permission === 'string' && permission !== '' && !permissions.includes(permission)) {
      permissions.push(permission)
    }
  }
  const hosts: string[] = []
  const addHosts = (patterns: readonly unknown[]): void => {
    for (const pattern of patterns) {
      if (typeof pattern === 'string' && pattern !== '' && !hosts.includes(pattern)) hosts.push(pattern)
    }
  }
  // In manifest order, as Chrome reads it: a permission that is itself a host pattern (`https://*/*` in
  // older manifests) is site access, not an API, so it belongs here rather than in `permissions`.
  addHosts(permissions.filter(isSitePattern))
  addHosts(manifest.host_permissions ?? [])
  for (const script of manifest.content_scripts ?? []) addHosts(script.matches ?? [])
  const apiPermissions = permissions.filter((permission) => !isSitePattern(permission))
  // Raw patterns, not a summary: "every site" is a way of saying it (shared/summarizeSites), and
  // collapsing here would lose which patterns the manifest actually declared.
  return { permissions: apiPermissions, sites: hosts }
}


