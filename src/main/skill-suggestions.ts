/**
 * The suggestion ledger: reads what the person asked, folds it into offers, and remembers refusals.
 *
 * The evidence comes from two places on purpose. Chat records are the source of the requests, and they
 * are read from disk rather than from the agent process, so a conversation answered by either engine
 * counts the same and a reply made before a restart still counts. Browsing history supplies the site a
 * request belongs to when an older chat record did not store one, and the imported file is read too:
 * "imported after first launch" must be learned from immediately, not after the next idle moment.
 *
 * Nothing here talks to a window. `learn()` is called by the main process at startup, after a reply
 * finishes, and after an import; each call replaces the view and pushes it through `onChange`.
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { projectPiChatJsonl } from '../shared/pi-chat-projection'

import {
  buildSuggestions,
  emptySuggestions,
  suggestionsView,
  type ObservedPrompt,
  type SkillSuggestionsView,
  type SuggestionRecord,
  type SuggestionsFile
} from '../shared/skill-suggestions'
import { normaliseSite } from '../shared/skill-file'

/** The chat record pieces this module reads. Deliberately structural: nothing here owns chat storage. */
interface StoredChatMessage {
  id?: unknown
  role?: unknown
  text?: unknown
  kind?: unknown
  site?: unknown
  references?: unknown
}

export interface SuggestionOptions {
  /** `.suggestions.json` beside the skills. */
  file: string
  chatsDirectory: string
  /** Visits, live and imported, folded by url: used to find the site an older request belongs to. */
  visits?: () => Array<{ url: string; visitedAt: number }>
  now?: () => number
  /** Called with a fresh view after every learning pass or decision. */
  onChange?: (view: SkillSuggestionsView) => void
}

const MAX_CHATS = 300

/** The host of a page reference, as a site key. */
const siteOfUrl = (value: unknown): string | undefined => {
  if (typeof value !== 'string' || value === '') return undefined
  try {
    return normaliseSite(new URL(value).hostname)
  } catch {
    return undefined
  }
}

/**
 * Requests with the reply that followed each, from one stored chat.
 *
 * A user message's site is the one the record kept. When it did not keep one (a chat from before this
 * existed), the first page the person quoted is used: it is a fact they attached to the request, not a
 * guess from the request's words.
 */
export const promptsFromMessages = (chatId: string, rawMessages: unknown[]): ObservedPrompt[] => {
  if (chatId === '') return []
  const messages: StoredChatMessage[] = rawMessages
    .filter((entry): entry is StoredChatMessage => typeof entry === 'object' && entry !== null && !Array.isArray(entry))
  const prompts: ObservedPrompt[] = []
  for (let index = 0; index < messages.length; index += 1) {
    const message = messages[index]!
    if (message.role !== 'user' || message.kind !== undefined) continue
    if (typeof message.text !== 'string' || message.text.trim() === '') continue
    if (typeof message.id !== 'string') continue
    // The reply is the next assistant turn. A tool turn in between is still part of the same answer.
    let replyId: string | undefined
    for (let next = index + 1; next < messages.length; next += 1) {
      const candidate = messages[next]!
      if (candidate.role === 'assistant' && candidate.kind === undefined && typeof candidate.id === 'string') {
        replyId = candidate.id
        break
      }
      if (candidate.role === 'user') break
    }
    let site = typeof message.site === 'string' ? normaliseSite(message.site) : ''
    if (site === '' && Array.isArray(message.references)) {
      for (const reference of message.references) {
        if (typeof reference !== 'object' || reference === null || Array.isArray(reference)) continue
        const fromReference = siteOfUrl((reference as { url?: unknown }).url)
        if (fromReference !== undefined && fromReference !== '') {
          site = fromReference
          break
        }
      }
    }
    const at = typeof (message as { startedAt?: unknown }).startedAt === 'number' ? (message as { startedAt: number }).startedAt : 0
    prompts.push({
      chatId,
      messageId: message.id,
      ...(replyId === undefined ? {} : { replyId }),
      text: message.text,
      ...(site === '' ? {} : { site }),
      at
    })
  }
  return prompts
}

export const promptsFromChat = (chat: unknown): ObservedPrompt[] => {
  if (typeof chat !== 'object' || chat === null || Array.isArray(chat)) return []
  // Parsed JSON: the shape is checked field by field below, then named once for local use.
  const record = chat as { id?: unknown; messages?: unknown }
  if (typeof record.id !== 'string' || record.id === '' || !Array.isArray(record.messages)) return []
  return promptsFromMessages(record.id, record.messages)
}

/** Requests from one pi JSONL session file, including rows that only exist as legacy metadata. */
export const promptsFromPiChat = (text: string, fallbackChatId = ''): ObservedPrompt[] => {
  const projection = projectPiChatJsonl(text, fallbackChatId === '' ? {} : { chatId: fallbackChatId })
  const chatId = projection.header?.id ?? fallbackChatId
  if (chatId === '') return []
  return promptsFromMessages(chatId, projection.messages)
}

export class SkillSuggestions {
  private readonly file: string
  private readonly chatsDirectory: string
  private readonly visits: () => Array<{ url: string; visitedAt: number }>
  private readonly now: () => number
  private readonly onChange: ((view: SkillSuggestionsView) => void) | null
  private data: SuggestionsFile
  private prompts: ObservedPrompt[] = []
  private learning: Promise<SkillSuggestionsView> | null = null

  constructor(options: SuggestionOptions) {
    this.file = options.file
    this.chatsDirectory = options.chatsDirectory
    this.visits = options.visits ?? (() => [])
    this.now = options.now ?? Date.now
    this.onChange = options.onChange ?? null
    this.data = this.read()
  }

  private read(): SuggestionsFile {
    try {
      const parsed = JSON.parse(readFileSync(this.file, 'utf8')) as Partial<SuggestionsFile>
      return {
        version: 1,
        suggestions: Array.isArray(parsed.suggestions) ? (parsed.suggestions as SuggestionRecord[]) : [],
        declined: Array.isArray(parsed.declined) ? (parsed.declined as SuggestionsFile['declined']) : [],
        accepted: Array.isArray(parsed.accepted) ? (parsed.accepted as SuggestionsFile['accepted']) : [],
        learnedAt: typeof parsed.learnedAt === 'number' ? parsed.learnedAt : 0
      }
    } catch {
      return emptySuggestions()
    }
  }

  private write(): void {
    try {
      writeFileSync(this.file, `${JSON.stringify(this.data, null, 2)}\n`, 'utf8')
    } catch {
      // Keeping the in-memory view is still useful for this session; failing the decision is not.
    }
  }

  /** Every top-level chat file, newest first; a .jsonl file wins over its legacy .json twin. */
  private readChats(): ObservedPrompt[] {
    let files: string[] = []
    try {
      files = readdirSync(this.chatsDirectory, { withFileTypes: true })
        .filter((entry) => entry.isFile() && (entry.name.endsWith('.jsonl') || entry.name.endsWith('.json')))
        .map((entry) => entry.name)
    } catch {
      return []
    }
    const stems = new Map<string, { jsonl: boolean; json: boolean }>()
    for (const name of files) {
      const isJsonl = name.endsWith('.jsonl')
      const stem = isJsonl ? name.slice(0, -'.jsonl'.length) : name.slice(0, -'.json'.length)
      const current = stems.get(stem) ?? { jsonl: false, json: false }
      if (isJsonl) current.jsonl = true
      else current.json = true
      stems.set(stem, current)
    }
    const prompts: ObservedPrompt[] = []
    for (const [stem, kinds] of [...stems.entries()].slice(0, MAX_CHATS)) {
      try {
        if (kinds.jsonl) {
          const text = readFileSync(join(this.chatsDirectory, `${stem}.jsonl`), 'utf8')
          const projection = projectPiChatJsonl(text, { chatId: stem })
          const chatId = projection.header?.id ?? stem
          prompts.push(...promptsFromMessages(chatId, projection.messages))
        } else if (kinds.json) {
          prompts.push(...promptsFromChat(JSON.parse(readFileSync(join(this.chatsDirectory, `${stem}.json`), 'utf8'))))
        }
      } catch {
        continue
      }
    }
    return prompts
  }

  /**
   * Fills in sites for prompts that have none, using the most recent visit to a host mentioned in the
   * request. The visit list is folded to the newest per url first: a chat from yesterday may predate
   * the `site` field but the same site is still in history.
   */
  private withVisitedSites(prompts: ObservedPrompt[]): ObservedPrompt[] {
    const visits = this.visits()
    if (visits.length === 0) return prompts
    return prompts.map((prompt) => {
      if (prompt.site !== undefined) return prompt
      const words = prompt.text.toLowerCase()
      for (const visit of visits) {
        const host = siteOfUrl(visit.url)
        if (host === undefined || host === '') continue
        const bare = host.split('.')[0] ?? host
        if (bare.length >= 3 && words.includes(bare)) return { ...prompt, site: host }
      }
      return prompt
    })
  }

  /** Re-reads the evidence. Concurrent calls share one pass, so an event storm cannot read 300 files 30 times. */
  learn(): Promise<SkillSuggestionsView> {
    if (this.learning !== null) return this.learning
    this.learning = Promise.resolve().then(() => {
      const prompts = this.withVisitedSites(this.readChats())
      this.prompts = prompts
      // Keep the evidence for the offer cards, and keep `offeredAt` across passes so a one-off stays one-off.
      const previous = new Map(this.data.suggestions.map((record) => [record.id, record.offeredAt]))
      const built = buildSuggestions({
        prompts,
        declined: this.data.declined.map((entry) => entry.id),
        accepted: this.data.accepted.map((entry) => entry.id),
        now: this.now()
      })
      this.data = {
        ...this.data,
        learnedAt: this.now(),
        suggestions: built.map((record) => {
          const offeredAt = previous.get(record.id)
          return offeredAt === undefined ? record : { ...record, offeredAt }
        })
      }
      this.write()
      this.onChange?.(this.view())
      return this.view()
    })
    void this.learning.finally(() => {
      this.learning = null
    })
    return this.learning
  }

  view(): SkillSuggestionsView {
    return suggestionsView(this.data, this.prompts, this.now())
  }

  dismiss(id: string): SkillSuggestionsView {
    const view = this.view()
    const offer = view.offers.find((entry) => entry.id === id)
    if (offer !== undefined) {
      this.data = {
        ...this.data,
        declined: [...this.data.declined.filter((entry) => entry.id !== id), {
          id,
          text: offer.text,
          ...(offer.site === undefined ? {} : { site: offer.site }),
          at: this.now()
        }],
        suggestions: this.data.suggestions.filter((entry) => entry.id !== id)
      }
      this.write()
    }
    this.onChange?.(this.view())
    return this.view()
  }

  /** A skill now exists for this offer. It is not offered again, and a refusal is not kept beside it. */
  accept(id: string, skillName: string): SkillSuggestionsView {
    this.data = {
      ...this.data,
      accepted: [...this.data.accepted.filter((entry) => entry.id !== id), { id, skill: skillName, at: this.now() }],
      declined: this.data.declined.filter((entry) => entry.id !== id),
      suggestions: this.data.suggestions.filter((entry) => entry.id !== id)
    }
    this.write()
    this.onChange?.(this.view())
    return this.view()
  }

  /** Marks the address-bar offer as spent, so it appears once. */
  markOffered(id: string): SkillSuggestionsView {
    this.data = {
      ...this.data,
      suggestions: this.data.suggestions.map((record) =>
        record.id === id && record.offeredAt === undefined ? { ...record, offeredAt: this.now() } : record
      )
    }
    this.write()
    this.onChange?.(this.view())
    return this.view()
  }
}
