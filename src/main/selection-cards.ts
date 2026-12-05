/**
 * The selection result cards: their state, and the links their generated document carries.
 *
 * Kept out of `index.ts` because the card is a small state machine, not more wiring: one state per id
 * (loading, answer or error), one place that turns a link into a close, a copy or a write, and one
 * place that renders the document. The manager owns the native view; this owns what the view says.
 *
 * Bounded on purpose: a card holds a selection and a model answer, and an unbounded map would keep
 * every explanation for as long as the app runs. The oldest is dropped, and its view closed if it is
 * the one on screen - only one card is shown per window anyway.
 */
import { clipboard } from 'electron'
import type { PageLanguage } from '../shared/page-copy'
import {
  SELECTION_CARD_URL,
  type SelectionCardData,
  type SelectionTaskKind,
  type SelectionTaskRequest
} from '../shared/selection-card'
import { selectionCopy, type SelectionCopy } from '../shared/selection-copy'
import {
  isSelectionWriteMode,
  writeRefusal,
  type SelectionTargetInfo,
  type SelectionWriteMode
} from '../shared/selection-write'
import type { BrowserManager } from './browser-manager'
import { renderSelectionCardPage } from './selection-card-page'
import { selectionProblem } from './translate'

export interface SelectionCardsHost {
  /** One background model turn. A rejection becomes the card's error sentence. */
  turn(request: SelectionTaskRequest): Promise<{ text: string }>
  /** The interface language at the moment the card is drawn, not the one it opened in. */
  language(): PageLanguage
}

interface SelectionCardEntry {
  readonly manager: BrowserManager
  readonly tabId: number
  readonly target: SelectionTargetInfo | null
  data: SelectionCardData
}

const MAX_SELECTION_CARDS = 8

const cardUrl = (id: string): string => `${SELECTION_CARD_URL}?id=${encodeURIComponent(id)}&v=${Date.now()}`

export class SelectionCards {
  private readonly cards = new Map<string, SelectionCardEntry>()

  constructor(private readonly host: SelectionCardsHost) {}

  /**
   * Ask the background model about a selection and show the answer in a card under it.
   *
   * The card is created immediately in its loading state, so a slow model looks like work rather than
   * a button that did nothing. A failure replaces that state with the provider's own sentence.
   */
  begin(input: {
    manager: BrowserManager
    tabId: number
    kind: SelectionTaskKind
    text: string
    rect: { x: number; y: number; width: number; height: number }
    target: SelectionTargetInfo | null
  }): void {
    if (selectionProblem(input.text) !== null) return
    const id = crypto.randomUUID()
    const entry: SelectionCardEntry = {
      manager: input.manager,
      tabId: input.tabId,
      target: input.target,
      data: {
        id,
        kind: input.kind,
        text: input.text,
        status: 'loading',
        editable: writeRefusal(input.target) === null
      }
    }
    if (this.cards.size >= MAX_SELECTION_CARDS) {
      const oldest = this.cards.keys().next().value
      if (oldest !== undefined) this.forget(oldest)
    }
    this.cards.set(id, entry)
    if (!input.manager.showSelectionCard(input.tabId, id, input.rect)) {
      this.cards.delete(id)
      return
    }
    void (async () => {
      try {
        const answer = await this.host.turn({ kind: input.kind, text: input.text, language: this.host.language() })
        entry.data = { ...entry.data, status: 'done', answer: answer.text }
      } catch (error) {
        const reason = error instanceof Error ? error.message : String(error)
        entry.data = {
          ...entry.data,
          status: 'error',
          error: reason.trim() === '' ? selectionCopy(this.host.language()).failed : reason
        }
      }
      if (this.cards.get(id) !== entry) return
      entry.manager.reloadSelectionCard(id, cardUrl(id))
    })()
  }

  /** The card's own GET, and the four links its buttons are. */
  page(url: URL): Response {
    const id = url.searchParams.get('id') ?? ''
    const action = url.pathname.replace(/^\//, '')
    const entry = this.cards.get(id)
    if (action !== '') {
      if (entry === undefined) return new Response(null, { status: 204 })
      // After the response: reloading the card replaces the document that is waiting for this navigation.
      setTimeout(() => this.run(entry, id, action, url), 0)
      return new Response(null, { status: 204 })
    }
    if (entry === undefined) {
      return new Response('not found', { status: 404, headers: { 'content-type': 'text/plain; charset=utf-8' } })
    }
    return new Response(renderSelectionCardPage({ data: entry.data, lang: this.host.language() }), {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'cache-control': 'no-store'
      }
    })
  }

  private forget(id: string): void {
    const entry = this.cards.get(id)
    if (entry === undefined) return
    this.cards.delete(id)
    entry.manager.closeSelectionCard(id)
  }

  private run(entry: SelectionCardEntry, id: string, action: string, url: URL): void {
    const copy = selectionCopy(this.host.language())
    if (action === 'close') {
      this.forget(id)
      return
    }
    if (action === 'copy') {
      clipboard.writeText(
        entry.data.kind === 'rewrite' ? entry.data.answer ?? entry.data.text : entry.data.answer ?? ''
      )
      entry.data = { ...entry.data, notice: copy.copied }
      entry.manager.reloadSelectionCard(id, cardUrl(id))
      return
    }
    if (action !== 'apply') return
    const mode = url.searchParams.get('mode')
    const refusal = writeRefusal(entry.target)
    if (!isSelectionWriteMode(mode)) {
      entry.data = { ...entry.data, notice: copy.refusedMode }
    } else if (refusal !== null) {
      entry.data = { ...entry.data, notice: refusal === 'password' ? copy.refusedPassword : copy.refusedTarget }
    } else if (entry.data.answer === undefined || entry.data.answer.trim() === '') {
      entry.data = { ...entry.data, notice: copy.failed }
    } else {
      const text = entry.data.answer
      const writeMode: SelectionWriteMode = mode
      void entry.manager.applySelectionWrite(entry.tabId, writeMode, text).then((status) => {
        if (this.cards.get(id) !== entry) return
        entry.data = { ...entry.data, notice: noticeFor(status, copy) }
        entry.manager.reloadSelectionCard(id, cardUrl(id))
      })
      return
    }
    entry.manager.reloadSelectionCard(id, cardUrl(id))
  }
}

/** The sentence a page verdict becomes on the card. */
function noticeFor(status: string, copy: SelectionCopy): string {
  if (status === 'ok') return copy.applied
  if (status === 'password') return copy.refusedPassword
  if (status === 'no-target') return copy.refusedTarget
  if (status === 'bad-mode') return copy.refusedMode
  return copy.refusedExec
}
