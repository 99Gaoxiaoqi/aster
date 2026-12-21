/**
 * The composer's unsent state, kept outside the component.
 *
 * Hiding the agent panel unmounts it. Everything typed, attached or scrolled had lived in component
 * state, so closing and reopening the panel lost the draft and the reading position - two things the
 * user had already done and did not expect to repeat. The draft therefore lives here, keyed by the
 * conversation it belongs to:
 *
 *   memory   holds the whole draft, image bytes included, for as long as the renderer runs;
 *   storage  holds text, references, skill, position and each image's on-disk path - not the bytes,
 *            which live in `draft-media/<chatId>/` in the main process.
 *
 * Two conversations have two drafts. `'new'` is the key used before a chat record exists.
 */
/** Composer attachment limits, shared by the draft model and the picker. */
export const MAX_ATTACHED_IMAGES = 4
export const MAX_IMAGE_BYTES = 4 * 1024 * 1024

export interface DraftReference {
  tabId?: number
  title: string
  url: string
}

export interface DraftImage {
  id: string
  name: string
  mediaType: string
  /** Base64, without the `data:` prefix. Empty after a reload until the bytes come back from disk. */
  data: string
  /** Where `aster:draft:put` wrote it; what survives a reload. */
  path?: string
}

export interface ComposerDraft {
  text: string
  images: DraftImage[]
  references: DraftReference[]
  skill: string | null
  /** Values for the selected skill's declared inputs; keyed by the input name. */
  inputs: Record<string, string>
  scrollTop: number
  /**
   * Whether this draft has already offered the page it was opened on as a reference.
   *
   * Seeding is one-shot per message: removing the chip has to stay removed, including across a
   * reload, or the same page would come back and the person would have to remove it again.
   */
  contextSeeded: boolean
}

export interface DraftStorage {
  getItem(key: string): string | null
  setItem(key: string, value: string): void
}

export const emptyDraft = (): ComposerDraft => ({
  text: '',
  images: [],
  references: [],
  skill: null,
  inputs: {},
  scrollTop: 0,
  contextSeeded: false
})

export const draftKey = (chatId: string | undefined): string => `aster.composer.${chatId ?? 'new'}`

const textOf = (value: unknown): string => (typeof value === 'string' ? value : '')

const inputsOf = (value: unknown): Record<string, string> => {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return {}
  const out: Record<string, string> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string' && key !== '') out[key] = entry
  }
  return out
}

const referencesOf = (value: unknown): DraftReference[] => {
  if (!Array.isArray(value)) return []
  const references: DraftReference[] = []
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') continue
    const source = entry as Record<string, unknown>
    if (typeof source.url !== 'string' || typeof source.title !== 'string') continue
    references.push({
      ...(typeof source.tabId === 'number' ? { tabId: source.tabId } : {}),
      title: source.title,
      url: source.url
    })
  }
  return references
}

/** Image metadata that survives a reload; the bytes are read back from the path when needed. */
const imagesOf = (value: unknown): DraftImage[] => {
  if (!Array.isArray(value)) return []
  const images: DraftImage[] = []
  for (const entry of value) {
    if (entry === null || typeof entry !== 'object') continue
    const source = entry as Record<string, unknown>
    if (typeof source.id !== 'string' || source.id === '') continue
    if (typeof source.mediaType !== 'string' || source.mediaType === '') continue
    if (typeof source.path !== 'string' || source.path === '') continue
    images.push({
      id: source.id,
      name: typeof source.name === 'string' && source.name !== '' ? source.name : 'image',
      mediaType: source.mediaType,
      data: '',
      path: source.path
    })
  }
  return images
}

/** Parse what storage returned; a damaged draft is an empty one, never a crash on panel open. */
export const parseDraft = (raw: string | null): ComposerDraft => {
  if (raw === null || raw.trim() === '') return emptyDraft()
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    return {
      text: textOf(parsed.text),
      images: imagesOf(parsed.images),
      references: referencesOf(parsed.references),
      skill: typeof parsed.skill === 'string' && parsed.skill !== '' ? parsed.skill : null,
      inputs: inputsOf(parsed.inputs),
      contextSeeded: parsed.contextSeeded === true,
      scrollTop:
        typeof parsed.scrollTop === 'number' && Number.isFinite(parsed.scrollTop)
          ? Math.max(0, parsed.scrollTop)
          : 0
    }
  } catch {
    return emptyDraft()
  }
}

const memory = new Map<string, ComposerDraft>()

export const loadDraft = (chatId: string | undefined, storage?: DraftStorage): ComposerDraft => {
  const key = draftKey(chatId)
  const kept = memory.get(key)
  if (kept) return structuredClone(kept)
  const parsed = parseDraft(storage?.getItem(key) ?? null)
  memory.set(key, parsed)
  return structuredClone(parsed)
}

/** Storage-only write: memory keeps whatever it already has. */
const writeDraft = (chatId: string | undefined, draft: ComposerDraft, storage?: DraftStorage): void => {
  // Bytes stay in memory; the path is what makes the attachment survive a reload. An image whose
  // write failed has no path, and is (honestly) not offered as one that would come back.
  const images = draft.images.flatMap((image) =>
    image.path === undefined
      ? []
      : [{ id: image.id, name: image.name, mediaType: image.mediaType, path: image.path }]
  )
  storage?.setItem(
    draftKey(chatId),
    JSON.stringify({
      text: draft.text,
      images,
      references: draft.references,
      skill: draft.skill,
      inputs: draft.inputs,
      contextSeeded: draft.contextSeeded,
      scrollTop: draft.scrollTop
    })
  )
}

/** How long typing may pause before the draft reaches localStorage. */
export const DRAFT_PERSIST_DELAY_MS = 200

export interface DraftTimers {
  setTimeout(fn: () => void, ms: number): unknown
  clearTimeout(handle: unknown): void
}

export interface DraftPersister {
  /** Remember the draft in memory now and write it to storage once typing pauses. */
  schedule(chatId: string | undefined, draft: ComposerDraft, storage?: DraftStorage): void
  /** Write every pending draft now, e.g. when the surface goes away. */
  flush(storage?: DraftStorage): void
  /** Drop the pending write for one conversation, e.g. when a send replaces the draft. */
  cancel(chatId: string | undefined): void
}

const defaultTimers: DraftTimers = {
  setTimeout: (fn, ms) => globalThis.setTimeout(fn, ms),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof globalThis.setTimeout>)
}

interface PendingWrite {
  readonly chatId: string | undefined
  readonly draft: ComposerDraft
  readonly storage: DraftStorage | undefined
  handle: unknown
}

/**
 * A debounced writer for the composer draft.
 *
 * Keystrokes used to run `structuredClone` over the whole draft and `JSON.stringify` it into storage on
 * every input event. Now `schedule` remembers the new object in memory as-is (the patch already made a
 * fresh object and shared the images array) and only resets a trailing timer; the serialisation happens
 * once typing pauses, or right away on `flush`.
 */
export const createDraftPersister = (options: { delay?: number; timers?: Partial<DraftTimers> } = {}): DraftPersister => {
  const delay = options.delay ?? DRAFT_PERSIST_DELAY_MS
  const timers: DraftTimers = { ...defaultTimers, ...options.timers }
  const pending = new Map<string, PendingWrite>()
  const write = (entry: PendingWrite, storage: DraftStorage | undefined): void => {
    writeDraft(entry.chatId, entry.draft, storage)
  }
  return {
    schedule(chatId, draft, storage) {
      const key = draftKey(chatId)
      const previous = pending.get(key)
      if (previous !== undefined) timers.clearTimeout(previous.handle)
      memory.set(key, draft)
      const entry: PendingWrite = { chatId, draft, storage, handle: undefined }
      entry.handle = timers.setTimeout(() => {
        if (pending.get(key) === entry) pending.delete(key)
        write(entry, entry.storage)
      }, delay)
      pending.set(key, entry)
    },
    flush(storage) {
      for (const entry of pending.values()) {
        timers.clearTimeout(entry.handle)
        write(entry, storage === undefined ? entry.storage : storage)
      }
      pending.clear()
    },
    cancel(chatId) {
      const key = draftKey(chatId)
      const entry = pending.get(key)
      if (entry !== undefined) {
        timers.clearTimeout(entry.handle)
        pending.delete(key)
      }
    }
  }
}

const sharedDraftSaves = createDraftPersister()

/** The typing path: remember in memory without cloning, and debounce the storage write. */
export const scheduleDraftSave = (chatId: string | undefined, draft: ComposerDraft, storage?: DraftStorage): void => {
  sharedDraftSaves.schedule(chatId, draft, storage)
}

export const saveDraft = (chatId: string | undefined, draft: ComposerDraft, storage?: DraftStorage): void => {
  // A pending typing write holds an older draft and would land after this one; cancel it first.
  sharedDraftSaves.cancel(chatId)
  memory.set(draftKey(chatId), structuredClone(draft))
  writeDraft(chatId, draft, storage)
}

export const clearDraft = (chatId: string | undefined, storage?: DraftStorage): void => {
  sharedDraftSaves.cancel(chatId)
  const key = draftKey(chatId)
  memory.set(key, emptyDraft())
  storage?.setItem(key, JSON.stringify(emptyDraft()))
}
