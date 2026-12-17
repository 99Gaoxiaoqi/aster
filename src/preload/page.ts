// The page-side preload entry: one file per trust boundary, slices inside it.
//
// This is the only page-side file that knows how to reach Electron. A sandboxed preload has **no**
// `contextBridge` global - measured on a real window on 2026-11-20, where reading `globalThis.contextBridge`
// found nothing and every `aster://` page came up without the object while the suite stayed green, because
// the tests had injected a fake. The acquisition lives here, once, so the slices stay testable and the
// mistake cannot be made twice in two files.
//
// What a page can reach is decided by the slices, not by this file:
//
//   page-identity.ts   `aster://` pages get a frozen `{ entry: 'page-identity' }`; every other scheme gets
//                      nothing at all.
//   page-selection.ts  nothing on `window`; it relays the page's own `postMessage` traffic to main and back.
//
// Neither one adds a global of its own, and neither writes to a console: opening a tab and doing nothing must
// produce no new log lines.

import { installPageIdentity } from './page-identity';
import { installLinkRelay, type LinkDocument } from './page-links';
import { installRecordRelay } from './page-recorder';
import { installSelectionRelay, type SelectionEnv } from './page-selection';

interface ElectronForPage {
  readonly contextBridge?: { exposeInMainWorld: (key: string, api: unknown) => void };
  readonly ipcRenderer?: {
    send: (channel: string, payload: unknown) => void;
    on: (channel: string, listener: (event: unknown, payload: unknown) => void) => void;
  };
}

/**
 * The Electron module, or `null` where it cannot be reached.
 *
 * `require` is the documented way in from a sandboxed preload. In a Node test process it resolves to the path
 * of the binary rather than the module, so the shape is checked rather than assumed, and a miss returns `null`
 * instead of throwing.
 */
const electronForPage = (): ElectronForPage | null => {
  try {
    return require('electron') as ElectronForPage;
  } catch {
    return null;
  }
};

const pageWindow = (): SelectionEnv['window'] | null => {
  // Reached through `globalThis` because this file is compiled with the node config, whose lib has no DOM.
  const candidate = (globalThis as { window?: SelectionEnv['window'] }).window;
  return candidate ?? null;
};

const install = (): void => {
  const electron = electronForPage();
  if (electron === null) return;

  // Subframes inherit this preload; their relays belong to the main frame only.
  if ((process as { isMainFrame?: boolean }).isMainFrame === false) return;

  const bridge = electron.contextBridge;
  const page = (globalThis as { location?: { protocol: string } }).location;
  if (bridge !== undefined && page !== undefined) {
    installPageIdentity({ bridge, protocol: page.protocol });
  }

  const ipc = electron.ipcRenderer;
  const windowLike = pageWindow();
  if (ipc !== undefined && windowLike !== null) {
    installSelectionRelay({ ipc, window: windowLike });
    // Recording reports through the same `postMessage` traffic; main ignores steps when no recording is
    // open, so this listener is inert until someone presses record.
    installRecordRelay({ ipc, window: windowLike });
  }

  // Links are reported from the document, so the relay needs one; a page without a document (an
  // extension's service worker) has no links to report either.
  const document = (globalThis as { document?: LinkDocument }).document;
  if (ipc !== undefined && document !== undefined && page !== undefined) {
    installLinkRelay({ ipc, document, location: page });
  }

};

install();
