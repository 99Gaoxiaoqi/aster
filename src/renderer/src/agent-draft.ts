/**
 * The composer's unsent state, kept outside the component.
 *
 * Hiding the agent panel unmounts it. Everything typed, attached or scrolled had lived in component
 * state, so closing and reopening the panel lost the draft and the reading position - two things the
 * user had already done and did not expect to repeat. The draft therefore lives here, keyed by the
 * conversation it belongs to:
 *
 *   memory   holds the whole draft, image bytes included, for as long as the renderer runs;
 *   storage  holds everything except images, so a renderer reload keeps the text, page references,
 *            skill choice and scroll position without turning localStorage into an image store.
 *
 * Two conversations have two drafts. `'new'` is the key used before a chat record exists.
 */
export interface DraftReference {
  tabId?: number
  title: string
  url: string
}

export interface DraftImage {
  id: string
  name: string
  mediaType: string
  /** Base64, without the `data:` prefix. */
  data: string
}

export interface ComposerDraft {
  text: string
  images: DraftImage[]
  references: DraftReference[]
  skill: string | null
  /** Values for the selected skill's declared inputs; keyed by the input name. */
  inputs: Record<string, string>
  scrollTop: number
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
  scrollTop: 0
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

/** Parse what storage returned; a damaged draft is an empty one, never a crash on panel open. */
export const parseDraft = (raw: string | null): ComposerDraft => {
  if (raw === null || raw.trim() === '') return emptyDraft()
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>
    return {
      text: textOf(parsed.text),
      images: [],
      references: referencesOf(parsed.references),
      skill: typeof parsed.skill === 'string' && parsed.skill !== '' ? parsed.skill : null,
      inputs: inputsOf(parsed.inputs),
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

export const saveDraft = (chatId: string | undefined, draft: ComposerDraft, storage?: DraftStorage): void => {
  const key = draftKey(chatId)
  memory.set(key, structuredClone(draft))
  // Images stay in memory on purpose: a pasted screenshot is megabytes, and localStorage is measured
  // in a few of them. The text, references and position are small enough to survive a reload.
  storage?.setItem(
    key,
    JSON.stringify({
      text: draft.text,
      references: draft.references,
      skill: draft.skill,
      inputs: draft.inputs,
      scrollTop: draft.scrollTop
    })
  )
}

export const clearDraft = (chatId: string | undefined, storage?: DraftStorage): void => {
  const key = draftKey(chatId)
  memory.set(key, emptyDraft())
  storage?.setItem(key, JSON.stringify(emptyDraft()))
}
