/**
 * The downloads, media and app-level IPC families, assembled in one place.
 *
 * The second of six subsystems (#114). It is grouped this way because these four families share one
 * question - "what is this app doing with files it did not author" - and nothing else: the download
 * store, the media list, whether Aster is the default browser, and which version it is. None of them
 * needs the agent, the tabs beyond the sending window, or a profile.
 *
 * `app` and `shell` come through the door rather than being imported, because the root owns the single
 * Electron binding and a second `import { app } from 'electron'` here would be a second place that has
 * to agree about it.
 */

import type { DownloadStore } from '../../download-store'
import type { MediaManager } from '../../media-manager'
import type { RootServices } from '../root-services'
import { registerDefaultBrowserIpc } from '../default-browser'
import { registerDownloadsIpc } from '../downloads'
import { registerMediaIpc } from '../media'
import { registerUpdateIpc } from '../update'

export interface DownloadsMediaDeps {
  /** The download store, read per call: null until bootstrap has created it. */
  readonly downloads: () => DownloadStore | null
  /** The media list, read per call. */
  readonly mediaManager: () => MediaManager | null
  /** Electron's `app`, narrowed to the four members these two families read. */
  readonly app: Pick<Electron.App, 'isDefaultProtocolClient' | 'getName' | 'getVersion'>
  /** Electron's `shell`, for opening the system's default-apps page. */
  readonly shell: Pick<Electron.Shell, 'openExternal'>
}

export function assembleDownloadsMedia(root: RootServices, deps: DownloadsMediaDeps): void {
  registerDownloadsIpc({ downloads: deps.downloads, browserFor: root.browserFor })
  registerMediaIpc({ mediaManager: deps.mediaManager, browserFor: root.browserFor })
  registerDefaultBrowserIpc({ app: deps.app, shell: deps.shell })
  registerUpdateIpc({ app: deps.app })
}
