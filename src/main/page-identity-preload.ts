import { join } from 'node:path'

export const PAGE_IDENTITY_PRELOAD_ID = 'aster-page-identity'

const registered = new WeakSet<object>()

export interface PreloadSession {
  registerPreloadScript(script: {
    id: string
    type: 'frame'
    filePath: string
  }): string
}

/** Register the page-identity frame preload on a session once. Returns true when it was added. */
export const installPageIdentityPreload = (
  target: PreloadSession,
  filePath: string = join(__dirname, '../preload/page-identity.js')
): boolean => {
  if (registered.has(target)) return false
  target.registerPreloadScript({ id: PAGE_IDENTITY_PRELOAD_ID, type: 'frame', filePath })
  registered.add(target)
  return true
}

