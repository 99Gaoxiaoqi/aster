/**
 * What Aster noticed the person doing again, and what it may offer because of it.
 *
 * Two offers come from one observation, at two different thresholds:
 *
 *   - the same request, asked a second time, offers "save as a skill" under that reply;
 *   - the same request, asked three times at one site inside a rolling month, offers the skill once in
 *     the address bar instead, where it can be run on the spot.
 *
 * The state machine is deliberately small and lives here, apart from both the chat store and the
 * browser: every rule below is a function of records, never of a live window, so the dedupe, the
 * refusal list and the "one offer, not a stream of offers" property can be tested without either.
 *
 * The evidence is stored as *what was seen* - the request, the site, how often and when - and never as
 * a sentence. The sentence is composed where the interface language is known, so a person who switches
 * language does not keep reading yesterday's wording.
 */

/** One prompt as the chat record kept it. */
export interface ObservedPrompt {
  chatId: string
  messageId: string
  /** The assistant reply that came after it, when there was one: the offer's anchor. */
  replyId?: string
  text: string
  /** The host the person had open when asking, when the record knows it. */
  site?: string
  at: number
}

export type SuggestionState = 'new' | 'dismissed' | 'accepted'

export interface SuggestionRecord {
  /** Stable identity: site + normalised request. Pfennig-hashed, so it survives a restart. */
  id: string
  /** The request in the person's words, first occurrence. */
  text: string
  site?: string
  count: number
  firstAt: number
  lastAt: number
  /** Where the reply-level offer belongs: the newest reply to this request. */
  reply?: { chatId: string; messageId: string }
  /** The chats this request was seen in, newest first: the evidence an offer writer reads. */
  chats?: string[]
  state: SuggestionState
  /** When the address-bar offer was last shown, so it can be a one-off. */
  offeredAt?: number
}

/** The persisted half: what was declined, what was accepted, and what the learning pass saw. */
export interface SuggestionsFile {
  version: 1
  suggestions: SuggestionRecord[]
  declined: Array<{ id: string; text: string; site?: string; at: number }>
  accepted: Array<{ id: string; skill: string; at: number }>
  /** When the evidence was last read (`chats/` plus browsing). */
  learnedAt: number
}

export const emptySuggestions = (): SuggestionsFile => ({
  version: 1,
  suggestions: [],
  declined: [],
  accepted: [],
  learnedAt: 0
})

/** A rolling month: "the same request, at the same site, in the same period". */
export const SITE_WINDOW_MS = 30 * 24 * 3600_000

/** How many times a request must be seen before each kind of offer. */
export const REPLY_THRESHOLD = 2
export const SITE_THRESHOLD = 3

/** Requests shorter than this are chatter ("hi", "ok"), not a task worth a skill. */
const MIN_REQUEST_CHARS = 4

/**
 * Request identity. Case, surrounding space and runs of whitespace are ignored, because the same
 * sentence typed twice is the same request even when the keyboard spaces it differently.
 */
export const normaliseRequest = (text: string): string => text.trim().replace(/\s+/g, ' ').toLowerCase()

/** FNV-1a, 32 bits, base36. Enough to key a record; not a security boundary. */
const fnv = (text: string): string => {
  let hash = 0x811c9dc5
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(36)
}

export const suggestionId = (text: string, site?: string): string =>
  `${site === undefined || site === '' ? 'any' : site}:${fnv(normaliseRequest(text))}`

/** The folder-safe name an offer proposes. The agent may rename it when it actually writes the skill. */
export const suggestionSkillName = (text: string): string => {
  const trimmed = text
    .trim()
    .replace(/[<>:"/\\|?*\0]/g, ' ')
    .replace(/\s+/g, ' ')
    .slice(0, 48)
    .trim()
  return trimmed === '' ? 'saved-skill' : trimmed
}

export interface SuggestInput {
  prompts: readonly ObservedPrompt[]
  /** Ids the person has refused; these never return. */
  declined: readonly string[]
  /** Requests already turned into a skill (by any path). */
  accepted: readonly string[]
  now: number
}

/**
 * Folds observed prompts into suggestion records.
 *
 * Only records that have earned an offer are returned, so the caller cannot accidentally show a
 * one-off request. A declined or accepted id is dropped here rather than at the drawing site: two
 * places deciding "should this show" is how a refused offer comes back.
 */
export const buildSuggestions = (input: SuggestInput): SuggestionRecord[] => {
  const blocked = new Set([...input.declined, ...input.accepted])
  const groups = new Map<string, SuggestionRecord>()
  for (const prompt of input.prompts) {
    const normalised = normaliseRequest(prompt.text)
    if (normalised.length < MIN_REQUEST_CHARS) continue
    const site = prompt.site === undefined || prompt.site.trim() === '' ? undefined : prompt.site.trim().toLowerCase()
    const id = suggestionId(prompt.text, site)
    if (blocked.has(id)) continue
    const existing = groups.get(id)
    if (existing === undefined) {
      groups.set(id, {
        id,
        text: prompt.text.trim(),
        ...(site === undefined ? {} : { site }),
        count: 1,
        firstAt: prompt.at,
        lastAt: prompt.at,
        ...(prompt.replyId === undefined ? {} : { reply: { chatId: prompt.chatId, messageId: prompt.replyId } }),
        chats: [prompt.chatId],
        state: 'new'
      })
      continue
    }
    existing.count += 1
    // Newest first, at most three: the writer reads each chat, and four is already more context than
    // the judgement is worth.
    const chats = existing.chats ?? []
    if (!chats.includes(prompt.chatId)) existing.chats = [prompt.chatId, ...chats].slice(0, 3)
    if (prompt.at < existing.firstAt) existing.firstAt = prompt.at
    if (prompt.at >= existing.lastAt) {
      existing.lastAt = prompt.at
      // The newest occurrence owns the anchor: the offer should sit under the reply to the latest ask.
      if (prompt.replyId !== undefined) existing.reply = { chatId: prompt.chatId, messageId: prompt.replyId }
    }
  }

  const offers: SuggestionRecord[] = []
  for (const record of groups.values()) {
    const recent = input.prompts.filter(
      (prompt) =>
        prompt.at >= input.now - SITE_WINDOW_MS &&
        normaliseRequest(prompt.text) === normaliseRequest(record.text) &&
        (prompt.site ?? '').toLowerCase() === (record.site ?? '')
    ).length
    const replyWorthy = record.count >= REPLY_THRESHOLD && record.reply !== undefined
    const siteWorthy = record.site !== undefined && recent >= SITE_THRESHOLD
    if (!replyWorthy && !siteWorthy) continue
    offers.push(record)
  }
  return offers.sort((left, right) => right.lastAt - left.lastAt)
}

/** One offer, as the interface draws it. */
export interface SuggestionOffer {
  id: string
  text: string
  site?: string
  count: number
  /** How many of the count fall inside the rolling month that a site offer is about. */
  recentCount: number
  /**
   * When the first and newest of those asks were seen. The card states the range, not just the total:
   * "asked six times" is not checkable, "asked six times between 25/11 and 03/12" is - the person can
   * look at the dates and either recognise them or disagree with them.
   */
  firstAt: number
  lastAt: number
  skillName: string
  /** The reply the offer sits under, for the chat's offer card. */
  reply?: { chatId: string; messageId: string }
  /** The chats where the request was seen, newest first: read when the offer is written. */
  chats: string[]
  /** True when the evidence is strong enough for the address bar. */
  siteOffer: boolean
  offeredAt?: number
}

export const toOffer = (record: SuggestionRecord, now: number, prompts: readonly ObservedPrompt[]): SuggestionOffer => {
  const recent = prompts.filter(
    (prompt) =>
      prompt.at >= now - SITE_WINDOW_MS &&
      normaliseRequest(prompt.text) === normaliseRequest(record.text) &&
      (prompt.site ?? '').toLowerCase() === (record.site ?? '')
  ).length
  return {
    id: record.id,
    text: record.text,
    ...(record.site === undefined ? {} : { site: record.site }),
    count: record.count,
    recentCount: recent,
    firstAt: record.firstAt,
    lastAt: record.lastAt,
    skillName: suggestionSkillName(record.text),
    ...(record.reply === undefined ? {} : { reply: record.reply }),
    chats: record.chats ?? [],
    // The address-bar offer is shown once. The reply-level offer is not affected by having been shown.
    siteOffer: record.site !== undefined && recent >= SITE_THRESHOLD && record.offeredAt === undefined,
    ...(record.offeredAt === undefined ? {} : { offeredAt: record.offeredAt })
  }
}

/** What the renderer is sent: offers plus the count that belongs on the sidebar. */
export interface SkillSuggestionsView {
  offers: SuggestionOffer[]
  /** Offers that have not been accepted or refused. */
  pending: number
  learnedAt: number
  declined: number
}

export const suggestionsView = (
  file: SuggestionsFile,
  prompts: readonly ObservedPrompt[],
  now: number
): SkillSuggestionsView => {
  const records = buildSuggestions({
    prompts,
    declined: file.declined.map((entry) => entry.id),
    accepted: file.accepted.map((entry) => entry.id),
    now
  })
  // `offeredAt` is the difference between "still offerable" and "already spent"; it lives in the file,
  // not in the fold, so one merge here keeps the address bar a one-off after a restart.
  const spent = new Map(file.suggestions.filter((record) => record.offeredAt !== undefined).map((record) => [record.id, record.offeredAt!]))
  const offers = records.map((record) => {
    const offeredAt = spent.get(record.id)
    return toOffer(offeredAt === undefined ? record : { ...record, offeredAt }, now, prompts)
  })
  return {
    offers,
    pending: offers.length,
    learnedAt: file.learnedAt,
    declined: file.declined.length
  }
}

/** The offer anchored to a reply in the open chat, if one is still pending. */
export const offerForReply = (
  view: SkillSuggestionsView,
  chatId: string | undefined,
  messageId: string
): SuggestionOffer | undefined =>
  chatId === undefined
    ? undefined
    : view.offers.find((offer) => offer.reply?.chatId === chatId && offer.reply.messageId === messageId)

/** The address-bar offer for a host, if one is pending. */
export const offerForSite = (view: SkillSuggestionsView, host: string): SuggestionOffer | undefined => {
  const normalised = host.trim().toLowerCase().replace(/^www\./, '')
  if (normalised === '') return undefined
  return view.offers.find(
    (offer) =>
      offer.siteOffer &&
      offer.offeredAt === undefined &&
      offer.site !== undefined &&
      (normalised === offer.site || normalised.endsWith(`.${offer.site}`))
  )
}

/**
 * What the agent's welcome says for the page the person is on, in the order it is read:
 *
 *   1. their own skills about this site, because those are the work they already decided is theirs;
 *   2. requests they have made here often, in their own words, because that is the next thing they
 *      would probably ask again;
 *   3. the two built-in starters, as the floor.
 *
 * The starters are named by key, not by text: this function does not know the interface language.
 */
export interface WelcomeSkill {
  name: string
  description: string
  icon?: string
}

export interface WelcomeSuggestion {
  skillName: string
  text: string
  count: number
  site?: string
}

export interface WelcomeModel {
  skills: WelcomeSkill[]
  suggestions: WelcomeSuggestion[]
  starters: ReadonlyArray<{ id: 'summarize' | 'translate'; key: string }>
}

export const WELCOME_STARTERS: WelcomeModel['starters'] = [
  { id: 'summarize', key: 'agent.starterSummarize' },
  { id: 'translate', key: 'agent.starterTranslate' }
]

export const welcomeModel = (input: {
  host: string
  skills: ReadonlyArray<WelcomeSkill & { sites: string[] }>
  offers: readonly SuggestionOffer[]
  /** The interface's `coversHost`, passed in so this module needs no URL helpers. */
  covers: (site: string, host: string) => boolean
}): WelcomeModel => {
  const host = input.host.replace(/^www\./, '').toLowerCase()
  const skills = input.skills
    .filter((skill) => host !== '' && skill.sites.some((site) => input.covers(site, host)))
    .map((skill) => ({ name: skill.name, description: skill.description, ...(skill.icon === undefined ? {} : { icon: skill.icon }) }))
  const suggestions = input.offers
    .filter(
      (offer) =>
        offer.site !== undefined &&
        host !== '' &&
        (host === offer.site || host.endsWith(`.${offer.site}`))
    )
    .map((offer) => ({
      skillName: offer.skillName,
      text: offer.text,
      count: offer.count,
      ...(offer.site === undefined ? {} : { site: offer.site })
    }))
  return { skills, suggestions, starters: WELCOME_STARTERS }
}

/**
 * The sentence above an offer: how often, and over what stretch of time.
 *
 * It lives here, with the records, because three cards draw it - the Skills page row, the offer under
 * the reply, and (with its own rolling-month wording) the address bar - and three copies of one
 * sentence drift. The date format is passed in: main has no locale, and a card that formats its own
 * dates in a second place is how "25/11" and "11/25" end up on the same screen.
 *
 * A single day is not a range: "between 03/12 and 03/12" reads like a mistake, so the one-day case
 * has its own two strings rather than a special case in the caller.
 */
export const offerWhy = (
  t: (key: string, params?: Record<string, string | number>) => string,
  offer: Pick<SuggestionOffer, 'count' | 'firstAt' | 'lastAt' | 'site'>,
  formatDay: (ms: number) => string
): string => {
  const from = formatDay(offer.firstAt)
  const to = formatDay(offer.lastAt)
  const sameDay = from === to
  const site: Record<string, string> = offer.site === undefined ? {} : { site: offer.site }
  if (sameDay) {
    return offer.site === undefined
      ? t('skills.offer.timesOneDay', { count: offer.count, date: from })
      : t('skills.offer.timesOneDayAt', { count: offer.count, date: from, ...site })
  }
  return offer.site === undefined
    ? t('skills.offer.times', { count: offer.count, from, to })
    : t('skills.offer.timesAt', { count: offer.count, from, to, ...site })
}
