/**
 * Install the app's two internal schemes on every session a tab can browse in.
 *
 * The handlers are assigned during bootstrap, so they arrive through a getter; the set of served
 * sessions is this module's own because it is the thing that must be idempotent. A second
 * `protocol.handle` for one scheme throws, and every caller - the default session, a profile
 * partition, the split page session, a private window's session - reaches the same guard here.
 */
import type { Session } from 'electron'

export interface InternalProtocolHandlers {
  page: (request: Request) => Promise<Response>
  icon: (request: Request) => Promise<Response>
}

export interface InternalProtocolInstallerDeps {
  /** The handlers, or null before bootstrap has built them. */
  handlers: () => InternalProtocolHandlers | null
  iconScheme: string
}

export function initInternalProtocolInstaller(
  deps: InternalProtocolInstallerDeps
): (target: Session) => void {
  const served = new WeakSet<Session>()
  return (target) => {
    if (served.has(target)) return
    const handlers = deps.handlers()
    if (handlers === null) throw new Error('the internal protocol handlers are not installed yet')
    served.add(target)
    target.protocol.handle('aster', handlers.page)
    target.protocol.handle(deps.iconScheme, handlers.icon)
  }
}
