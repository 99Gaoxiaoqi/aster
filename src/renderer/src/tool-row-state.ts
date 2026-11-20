// Whether a tool row is open, remembered across a reload.
//
// The brief's second rule: the folded state is part of the content, not of the component. A `<details>`
// that keeps its own `open` attribute forgets everything the moment the panel re-renders from a fresh
// message list, which is exactly what happens on every `messages:set` and on every reload.
//
// So the answer lives in a storage the caller passes in. Tests pass a fake; the panel passes
// `window.localStorage`. When no storage is available the answer is "collapsed" - the safe direction,
// because a row that stays shut still says what happened, while a row forced open floods the transcript.

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
}

const KEY = (id: string): string => `aster.toolRow.open.${id}`;

/** Default is closed: an unknown id, an empty store and a throwing store all answer the same way. */
export const expandedFor = (storage: StorageLike | null, id: string): boolean => {
  if (storage === null || id === '') return false;
  try {
    return storage.getItem(KEY(id)) === '1';
  } catch {
    return false;
  }
};

export const setExpandedFor = (storage: StorageLike | null, id: string, open: boolean): void => {
  if (storage === null || id === '') return;
  try {
    storage.setItem(KEY(id), open ? '1' : '0');
  } catch {
    // A full quota must not break the transcript; the row simply goes back to remembering nothing.
  }
};

/**
 * The browser's storage, or `null` where it is not usable.
 *
 * Reading `localStorage` itself can throw (a locked-down context), so the access is guarded rather than
 * assumed - the same reason the certificate probe checks for the function before calling it.
 */
export const browserStorage = (): StorageLike | null => {
  try {
    const storage = (globalThis as { localStorage?: StorageLike }).localStorage;
    if (storage === undefined) return null;
    const probe = 'aster.toolRow.probe';
    storage.setItem(probe, '1');
    return storage;
  } catch {
    return null;
  }
};
