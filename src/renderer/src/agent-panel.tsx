import { Fragment, useEffect, useRef, useState } from 'react'
import type { ComponentPropsWithoutRef, ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { isUrlText, textOf } from './markdown-table'
import { useShell } from './store'
import { useTranslate } from './use-i18n'
import { useExitWhenClosed } from './use-exit-presence'
import { readableError } from './surface-error'
import { PermissionCardView } from './permission-card'
import { SkillRecorderPanel } from './skill-recorder-panel'
import { usePendingAction } from './pending-action'
import type { AgentMessage, AgentState, ChatSummary } from '../../shared/types'
import { canStartRun, canSwitchEngine, modelInfoOf } from '../../shared/engines'
import type { EngineInfo } from '../../shared/engines'
import { FIRST_ENGINE_MENU_PAGE, menuModelsEngine, menuOtherEngines, modelRowTag, type EngineMenuPage } from '../../shared/engine-menu'
import { engineLabel, engineModelLine, modelLabel } from './engine-label'
import { EngineMark } from './engine-mark'
import { groupModelsByBrand } from '../../shared/engine-brand'
import { coversHost } from '../../shared/skill-file'
import {
  missingRequiredInputs,
  openSkillRun,
  reduceSkillRun,
  runEnd,
  runInFlight,
  skillInputPairs,
  type SkillRunEvent,
  type SkillRunState
} from '../../shared/skill-run'
import { offerForReply, offerWhy, welcomeModel, type SkillSuggestionsView, type SuggestionOffer } from '../../shared/skill-suggestions'

/** A local calendar date for a sentence: the person's own locale, never a fixed `MM/DD`. */
const dayOf = (ms: number): string => new Date(ms).toLocaleDateString()
import { NO_SCHEDULE, pickToSchedule, type SchedulePick } from '../../shared/skill-schedule'
import { runSavedSkill } from './skill-offer-flow'
import { saveOutcome } from '../../shared/skill-offer'
import { SkillSchedulePicker } from './skill-schedule-picker'
import type { SkillListRow } from '../../shared/ipc'
import { effortLabelKey } from '../../shared/effort'
import { PersistedToolRow } from './tool-row'
import { SkillRunCard } from './skill-run-card'
import { arrivalsFor, type ArrivalState } from './message-arrival'
import {
  emptyDraft,
  loadDraft,
  saveDraft,
  type ComposerDraft,
  type DraftImage
} from './agent-draft'

const SparkIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v5M12 16v5M3 12h5M16 12h5M7.5 7.5l3 3M13.5 13.5l3 3M16.5 7.5l-3 3M10.5 13.5l-3 3" /></svg>
)

type MarkdownCellProps = ComponentPropsWithoutRef<'td'> & { node?: unknown }

/**
 * Title and class for one markdown table cell: the full text as `title`, and the url class when the cell
 * is nothing but an address. `node` is react-markdown's own syntax-tree entry and must not reach the DOM.
 */
const markdownCellAttributes = (children: ReactNode): { title?: string; className?: string } => {
  const text = textOf(children)
  return {
    ...(text.trim() === '' ? {} : { title: text }),
    ...(isUrlText(text) ? { className: 'url-cell' } : {})
  }
}

const MarkdownTableCell = ({ node: _node, children, ...rest }: MarkdownCellProps) => (
  <td {...rest} {...markdownCellAttributes(children)}>{children}</td>
)

const MarkdownTableHeader = ({ node: _node, children, ...rest }: MarkdownCellProps) => (
  <th {...rest} {...markdownCellAttributes(children)}>{children}</th>
)

/**
 * The half every chat command shares: the answer is the new conversation state, and the list the
 * conversations dialog draws has to be read again because a rename, a delete or a new chat changes it.
 *
 * One copy, used by the dialog's buttons and by the ✎ in the panel's title bar - a second copy is the one
 * that would drift the day a command starts answering something else.
 */
const applyChatChange = (
  setters: { setAgent: (state: AgentState) => void; setChats: (chats: ChatSummary[]) => void },
  state: AgentState
): Promise<void> => {
  setters.setAgent(state)
  return window.aster.agent.chats().then(setters.setChats)
}

function ChatListDialog() {
  const t = useTranslate()
  const open = useShell((state) => state.chatListOpen)
  const chats = useShell((state) => state.chats)
  const setChats = useShell((state) => state.setChats)
  const agent = useShell((state) => state.agent)
  const setAgent = useShell((state) => state.setAgent)
  const setOpen = useShell((state) => state.setChatListOpen)
  const [editingId, setEditingId] = useState<string | null>(null)
  const [name, setName] = useState('')
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  // A modal owes the keyboard a way out. Esc first cancels a rename in progress, then closes the
  // list; the capture phase is what keeps the key from reaching a page control under the dialog.
  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      if (editingId !== null) setEditingId(null)
      else setOpen(false)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, editingId, setOpen])

  useEffect(() => {
    if (!open) {
      setEditingId(null)
      setConfirmDeleteId(null)
      setError(null)
      return
    }
    void window.aster.agent.chats().then(setChats).catch((caught: unknown) => {
      setError(readableError(caught))
    })
  }, [open, setChats])

  if (!open) return null

  const afterChange = (state: AgentState) => applyChatChange({ setAgent, setChats }, state)

  return (
    <div className="overlay">
      <section aria-label={t('agent.conversations')} className="dialog chat-dialog">
        <div className="chat-dialog-head">
          <div>
            <h2>{t('agent.conversations')}</h2>
            <p>{t('agent.conversationsIntro')}</p>
          </div>
          <button
            className="primary"
            data-disabled-reason={agent.status === 'running' ? t('agent.switchWhileRunning') : undefined}
            disabled={agent.status === 'running'}
            onClick={() => {
              void window.aster.agent.chatNew()
                .then(afterChange)
                .catch((caught: unknown) => setError(readableError(caught)))
            }}
            type="button"
          >
            {t('agent.new')}
          </button>
        </div>

        <div className="chat-list">
          {chats.length === 0 ? <div className="empty-chat">{t('agent.empty')}</div> : chats.map((chat) => (
            <article className={`chat-row${chat.id === agent.chatId ? ' active' : ''}`} key={chat.id}>
              {editingId === chat.id ? (
                <form
                  className="rename-form"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void window.aster.agent.chatRename(chat.id, name)
                      .then(afterChange)
                      .then(() => {
                        setEditingId(null)
                        setError(null)
                      })
                      .catch((caught: unknown) => setError(readableError(caught)))
                  }}
                >
                  <input
                    autoFocus
                    onChange={(event) => setName(event.target.value)}
                    value={name}
                  />
                  <button className="primary" type="submit">{t('agent.save')}</button>
                  <button className="ghost" onClick={() => setEditingId(null)} type="button">{t('agent.cancel')}</button>
                </form>
              ) : (
                <>
                  <button
                    className="chat-open"
                    data-disabled-reason={
                      agent.status === 'running' && chat.id !== agent.chatId ? t('agent.switchWhileRunning') : undefined
                    }
                    disabled={agent.status === 'running' && chat.id !== agent.chatId}
                    onClick={() => {
                      void window.aster.agent.chatOpen(chat.id)
                        .then(afterChange)
                        .then(() => setOpen(false))
                        .catch((caught: unknown) => setError(readableError(caught)))
                    }}
                    type="button"
                  >
                    <strong>{chat.name}</strong>
                    <span>
                      {new Date(chat.updatedAt).toLocaleString()} · {t('agent.messageCount', { count: chat.messageCount })}
                    </span>
                    {chat.preview ? <small>{chat.preview}</small> : null}
                  </button>
                  <div className="chat-actions">
                    <button
                      className="ghost"
                      onClick={() => {
                        setEditingId(chat.id)
                        setName(chat.name)
                        setConfirmDeleteId(null)
                      }}
                      type="button"
                    >
                      {t('agent.rename')}
                    </button>
                    {confirmDeleteId === chat.id ? (
                      <>
                        {/* The second press is the one that deletes; before it there is a way back. */}
                        <button
                          className="danger"
                          onClick={() => {
                            void window.aster.agent.chatDelete(chat.id)
                              .then(afterChange)
                              .then(() => {
                                setConfirmDeleteId(null)
                                setError(null)
                              })
                              .catch((caught: unknown) => setError(readableError(caught)))
                          }}
                          type="button"
                        >
                          {t('agent.deleteConfirm')}
                        </button>
                        <button className="ghost" onClick={() => setConfirmDeleteId(null)} type="button">
                          {t('agent.cancel')}
                        </button>
                      </>
                    ) : (
                      <button className="ghost" onClick={() => setConfirmDeleteId(chat.id)} type="button">
                        {t('agent.delete')}
                      </button>
                    )}
                  </div>
                </>
              )}
            </article>
          ))}
        </div>

        {error ? <p className="chat-error">{error}</p> : null}
        <div className="dialog-actions">
          <button className="ghost" onClick={() => setOpen(false)} type="button">{t('agent.close')}</button>
        </div>
      </section>
    </div>
  )
}

/** Read one image file as bare base64, or null when the browser could not decode it. */
const readImage = (file: File): Promise<string | null> => {
  const { promise, resolve } = Promise.withResolvers<string | null>()
  const reader = new FileReader()
  reader.onload = () => {
    const result = reader.result
    resolve(typeof result === 'string' ? result.replace(/^data:[^;]+;base64,/, '') : null)
  }
  reader.onerror = () => resolve(null)
  reader.readAsDataURL(file)
  return promise
}

const MAX_ATTACHED_IMAGES = 4
const MAX_IMAGE_BYTES = 4 * 1024 * 1024

/**
 * The stop pill, present exactly while a run is.
 *
 * It used to be `{running ? <button/> : null}`: a run that ended made the control the cursor was on
 * vanish on that frame. The presence hook keeps it for one 80ms fade in the slot the send button is
 * about to use, so the swap is seen rather than felt as a miss.
 */
function StopButton({ running, label, onStop }: {
  running: boolean
  label: string
  onStop: () => void
}): React.JSX.Element | null {
  const stop = useExitWhenClosed<HTMLButtonElement>(running, () => undefined, 80)
  if (!stop.mounted) return null
  return (
    <button
      className={`stop${stop.leaving ? ' leaving' : ''}`}
      onAnimationEnd={stop.onAnimationEnd}
      onClick={onStop}
      type="button"
    >
      {label}
    </button>
  )
}

export function AgentPanel({ leaving = false, onAnimationEnd }: {
  /** Its dock in App is fading it out; the class carries the exit, the handler reports the end. */
  leaving?: boolean
  onAnimationEnd?: (event: React.AnimationEvent<HTMLElement>) => void
} = {}): React.JSX.Element {
  const t = useTranslate()
  const agent = useShell((state) => state.agent)
  const runTabs = useShell((state) => state.runTabs)
  const setAgent = useShell((state) => state.setAgent)
  const setChats = useShell((state) => state.setChats)
  const settings = useShell((state) => state.settings)
  const activeId = useShell((state) => state.activeId)
  const tabs = useShell((state) => state.tabs)
  const setSettingsOpen = useShell((state) => state.setSettingsOpen)
  const openSettings = useShell((state) => state.openSettings)
  const setChatListOpen = useShell((state) => state.setChatListOpen)
  const settingsOpen = useShell((state) => state.settingsOpen)
  const storage = typeof localStorage === 'undefined' ? undefined : localStorage
  const chatKey = agent.chatId
  // A run needs a usable engine, not a configured built-in provider: a CLI on this machine is
  // ready without any key. `canStartRun` reads the same catalog the model menu shows.
  const canRun = canStartRun(agent.engines)
  // A CLI that exists but could not answer is a different fact from "nothing installed": the catalog
  // hides it (a row failing on its first message is worse than no row), so its reason travels here.
  const failedCli = agent.unavailableEngines?.find((entry) => entry.failure !== undefined)
  const [sending, runSend] = usePendingAction()
  const scrollRef = useRef<HTMLDivElement>(null)
  const fileRef = useRef<HTMLInputElement>(null)
  const stickRef = useRef(true)
  const scrollTimer = useRef<number | null>(null)
  const chatKeyRef = useRef(chatKey)
  const [draft, setDraft] = useState<ComposerDraft>(() => loadDraft(chatKey, storage))
  const draftRef = useRef(draft)
  const [modelMenuOpen, setModelMenuOpen] = useState(false)
  // The picker closes on a switch and on the pill again; both ask for the exit, and the hook keeps
  // the menu mounted for its 80ms fade.
  const engineMenu = useExitWhenClosed<HTMLDivElement>(modelMenuOpen, () => setModelMenuOpen(false), 80)
  /** Which page the menu shows: the open engine's models, the other engines, or one of their models. */
  const [engineMenuPage, setEngineMenuPage] = useState<EngineMenuPage>(FIRST_ENGINE_MENU_PAGE)
  const [skills, setSkills] = useState<SkillListRow[]>([])
  const [skillsRead, setSkillsRead] = useState(false)
  const [run, setRun] = useState<SkillRunState | null>(null)
  const runRef = useRef<SkillRunState | null>(null)
  const skillRunRequest = useShell((state) => state.skillRunRequest)
  const clearSkillRunRequest = useShell((state) => state.clearSkillRunRequest)
  const [composerError, setComposerError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const suggestions = useShell((state) => state.suggestions)
  const setSuggestions = useShell((state) => state.setSuggestions)
  /**
   * The messages that arrived after the transcript was already on screen.
   *
   * A restored conversation replaces the whole list: animating every block would say "all of this
   * just happened" after a restart. The first observation (and every chat switch) is history and is
   * remembered silently; only an id appended later gets `message-enter`. The set is pruned to the ids
   * still present so a long session does not keep every id it ever saw.
   */
  const arrivalRef = useRef<ArrivalState | null>(null)
  const [entering, setEntering] = useState<ReadonlySet<string>>(new Set())
  useEffect(() => {
    const result = arrivalsFor(arrivalRef.current, agent.chatId ?? null, agent.messages.map((message) => message.id))
    arrivalRef.current = result.state
    if (result.reset) {
      setEntering(new Set())
      return
    }
    if (result.animate.length === 0) return
    const present = new Set(result.state.ids)
    setEntering((previous) => new Set([...previous].filter((id) => present.has(id)).concat(result.animate)))
  }, [agent.chatId, agent.messages])

  const applyDraft = (next: ComposerDraft): void => {
    draftRef.current = next
    setDraft(next)
  }

  // The card and its mirror are updated together so an event fired from a push (which sees the
  // previous render) reduces against the state the last event left, not against a stale one.
  const applyRun = (next: SkillRunState | null): void => {
    runRef.current = next
    setRun(next)
  }

  const dispatchRun = (event: SkillRunEvent): void => {
    const current = runRef.current
    if (current !== null) applyRun(reduceSkillRun(current, event))
  }

  const commitDraft = (patch: Partial<ComposerDraft>): void => {
    const next = { ...draftRef.current, ...patch }
    saveDraft(chatKeyRef.current, next, storage)
    applyDraft(next)
  }

  // A different conversation is a different draft. Save the one being left before loading the next,
  // so switching chats is not a data-loss operation.
  useEffect(() => {
    if (chatKeyRef.current === chatKey) return
    saveDraft(chatKeyRef.current, draftRef.current, storage)
    chatKeyRef.current = chatKey
    const next = loadDraft(chatKey, storage)
    applyDraft(next)
  }, [chatKey, storage])

  useEffect(
    () => () => {
      saveDraft(chatKeyRef.current, draftRef.current, storage)
      if (scrollTimer.current !== null) window.clearTimeout(scrollTimer.current)
    },
    [storage]
  )

  // Images in a draft that survived a reload keep their path but not their bytes; the composer needs
  // the bytes to preview and to send. Loading them here (once per image) keeps `parseDraft` free of
  // a main-process call and keeps a missing file from being an error on panel open.
  useEffect(() => {
    const missing = draftRef.current.images.filter((image) => image.data === '' && image.path !== undefined)
    if (missing.length === 0) return
    let cancelled = false
    void Promise.all(
      missing.map(async (image) => {
        const path = image.path
        if (path === undefined) return null
        const file = await window.aster.draftMedia.read(chatKey ?? 'new', path).catch(() => null)
        return file === null ? null : { id: image.id, file }
      })
    ).then((loaded) => {
      if (cancelled) return
      const byId = new Map(loaded.flatMap((entry) => (entry === null ? [] : [[entry.id, entry.file] as const])))
      if (byId.size === 0) return
      commitDraft({
        images: draftRef.current.images.map((image) => {
          const file = byId.get(image.id)
          return file === undefined ? image : { ...image, data: file.data, mediaType: file.mediaType }
        })
      })
    })
    return () => {
      cancelled = true
    }
  }, [draft.images, chatKey])

  // The reading position is part of the draft. Restored after the transcript has rendered, because a
  // scroll set before the content exists lands at 0 and looks like the position was never kept.
  useEffect(() => {
    const element = scrollRef.current
    if (!element) return
    const frame = requestAnimationFrame(() => {
      const saved = draftRef.current.scrollTop
      element.scrollTop = saved
      stickRef.current = element.scrollHeight - saved - element.clientHeight < 48
    })
    return () => cancelAnimationFrame(frame)
  }, [chatKey])

  useEffect(() => {
    if (!stickRef.current) return
    const element = scrollRef.current
    if (element) element.scrollTop = element.scrollHeight
  }, [agent.messages])

  useEffect(() => {
    let cancelled = false
    void window.aster.skills.list().then((list) => {
      if (cancelled) return
      setSkills(list)
      setSkillsRead(true)
    }).catch(() => {
      if (!cancelled) setSkillsRead(true)
    })
    return () => {
      cancelled = true
    }
    // A skill can be added from the market or the recorder while this panel is mounted; the settings
    // dialog closing is when a new one has certainly been written, and the composer's dropdown has
    // to show it without waiting for the next message.
  }, [agent.messages.length, settingsOpen])

  // A card belongs to the conversation it was opened for; switching chats hides it rather than
  // leaving a run's status beside a different transcript. Declared before the restore so a saved
  // draft's card is the one opened for the chat now on screen.
  useEffect(() => {
    applyRun(null)
  }, [agent.chatId])

  // Another surface asked for a card (the address bar's sparkle, the skills page). The request is
  // consumed once its row arrived: a panel opened by that click mounts before the skill list does.
  useEffect(() => {
    if (skillRunRequest === null || !skillsRead) return
    const request = skillRunRequest
    clearSkillRunRequest(request.id)
    const open = (row: SkillListRow): void => {
      commitDraft({ skill: row.name, ...(request.text === undefined ? {} : { text: request.text }) })
      applyRun(openSkillRun(row, request.seed))
    }
    const row = skills.find((entry) => entry.name === request.skill)
    if (row !== undefined) {
      open(row)
      return
    }
    // The list can be one render behind a skill just written (the market, the recorder): ask again
    // rather than telling the person a skill they are looking at does not exist.
    void window.aster.skills
      .list()
      .then((list) => {
        setSkills(list)
        const found = list.find((entry) => entry.name === request.skill)
        if (found === undefined) setActionError(t('runCard.missingSkill', { name: request.skill }))
        else open(found)
      })
      .catch(() => setActionError(t('runCard.missingSkill', { name: request.skill })))
  }, [skillRunRequest, skillsRead, skills])

  // A draft saved while a skill with inputs was selected comes back as the same card, with the values
  // it had. Without this, reopening the panel would show the skill chip and a form-less send.
  useEffect(() => {
    if (!skillsRead || runRef.current !== null) return
    const name = draftRef.current.skill
    if (name === null) return
    const row = skills.find((entry) => entry.name === name)
    if (row === undefined || (row.inputs?.length ?? 0) === 0) return
    applyRun(openSkillRun(row, draftRef.current.inputs))
  }, [skillsRead, skills, agent.chatId])

  // The agent's state is the run's progress. What that state *means* for the card is decided in
  // `runEnd` (shared/skill-run.ts), because an effect cannot be trusted to see the pushes in the one
  // order that gives the right answer: a deletion with nothing in flight sends "idle" and its reason as
  // two pushes, and deciding on the first one reported an interrupted run as finished.
  useEffect(() => {
    const current = runRef.current
    if (current === null) return
    const end = runEnd(current, agent)
    if (end.kind === 'settled') {
      dispatchRun({ type: 'settled', result: end.text })
      return
    }
    if (end.kind === 'stopped') {
      dispatchRun({ type: 'stopped', reason: end.reason })
      return
    }
    if (end.kind === 'failed') {
      dispatchRun({ type: 'failed', error: end.error })
      return
    }
    // A failure before the run was ever seen running is still worth showing; anything else is just an
    // idle snapshot this card is not waiting on.
    if (current.phase === 'running' && !current.sawRunning && agent.error !== undefined && agent.error !== '') {
      dispatchRun({ type: 'failed', error: agent.error })
    }
    // `agent.runStopReason` is read above, so it is a dependency: without it the second push of a
    // deletion (the one carrying the reason) would never reach this effect at all.
  }, [agent.status, agent.messages, agent.error, agent.runStopReason])

  const onScroll = (): void => {
    const element = scrollRef.current
    if (!element) return
    const top = element.scrollTop
    stickRef.current = element.scrollHeight - top - element.clientHeight < 48
    draftRef.current = { ...draftRef.current, scrollTop: top }
    if (scrollTimer.current !== null) window.clearTimeout(scrollTimer.current)
    scrollTimer.current = window.setTimeout(() => {
      saveDraft(chatKeyRef.current, draftRef.current, storage)
    }, 150)
  }

  const activeTab = tabs.find((tab) => tab.id === activeId)
  const activeHost = (() => {
    try {
      return new URL(activeTab?.url ?? '').hostname.replace(/^www\./, '')
    } catch {
      return ''
    }
  })()
  const missingRunInputs = run?.phase === 'collecting' ? missingRequiredInputs(run.inputs, run.values) : []
  const welcome = welcomeModel({
    host: activeHost,
    skills: skills.map((entry) => ({
      name: entry.name,
      description: entry.description ?? '',
      sites: entry.sites ?? [],
      ...(entry.icon === undefined ? {} : { icon: entry.icon })
    })),
    offers: suggestions.offers,
    covers: coversHost
  })

  const addReference = (): void => {
    if (!activeTab) return
    const references = draftRef.current.references
    if (references.some((reference) => reference.url === activeTab.url)) return
    commitDraft({
      references: [
        ...references,
        {
          ...(activeTab.id === undefined ? {} : { tabId: activeTab.id }),
          title: activeTab.title.trim() === '' ? activeTab.url : activeTab.title,
          url: activeTab.url
        }
      ]
    })
  }

  /**
   * The page the composer was opened on becomes a reference chip by itself.
   *
   * The same reference `addReference` writes: the chip says what the agent will be handed, and its ×
   * removes the page from this message. One chip per message - removing it sticks (the flag is in
   * the draft) until the draft is sent and cleared, so an unquoted page does not come back on the
   * next render.
   */
  useEffect(() => {
    if (draft.contextSeeded) return
    if (activeTab === undefined || !/^https?:/i.test(activeTab.url)) return
    const references = draftRef.current.references
    if (references.some((reference) => reference.url === activeTab.url)) {
      commitDraft({ contextSeeded: true })
      return
    }
    commitDraft({
      contextSeeded: true,
      references: [
        ...references,
        {
          ...(activeTab.id === undefined ? {} : { tabId: activeTab.id }),
          title: activeTab.title.trim() === '' ? activeTab.url : activeTab.title,
          url: activeTab.url
        }
      ]
    })
    // `commitDraft` is recreated each render on purpose (it reads the mirror); the three facts that
    // decide a seed are the draft's flag and which page is in front.
  }, [draft.contextSeeded, activeTab?.id, activeTab?.url])

  const pickImages = async (files: FileList | null): Promise<void> => {
    if (!files || files.length === 0) return
    const room = MAX_ATTACHED_IMAGES - draftRef.current.images.length
    if (room <= 0) {
      setComposerError(t('agent.imageLimit', { count: MAX_ATTACHED_IMAGES }))
      return
    }
    const loaded: DraftImage[] = []
    for (const file of [...files].slice(0, room)) {
      if (!file.type.startsWith('image/')) continue
      if (file.size > MAX_IMAGE_BYTES) {
        setComposerError(t('agent.imageTooLarge', { name: file.name }))
        continue
      }
      const data = await readImage(file)
      if (data !== null) {
        const id = crypto.randomUUID()
        let path: string | undefined
        try {
          path = await window.aster.draftMedia.put({
            chatId: chatKeyRef.current ?? 'new',
            id,
            mediaType: file.type,
            data
          })
        } catch {
          // The attachment is still usable in this renderer; it simply will not survive a reload.
          path = undefined
        }
        loaded.push({ id, name: file.name, mediaType: file.type, data, ...(path === undefined ? {} : { path }) })
      }
    }
    if (loaded.length > 0) {
      setComposerError(null)
      commitDraft({ images: [...draftRef.current.images, ...loaded] })
    }
  }

  const switchTo = (engineId: string, model: string, effort?: string | null): void => {
    void window.aster.agent
      .switchEngine({ engineId, model, ...(effort === undefined ? {} : { effort }) })
      .then((state) => {
        engineMenu.requestExit()
        setActionError(null)
        if (state) setAgent(state)
      })
      .catch((caught: unknown) => setActionError(readableError(caught)))
  }

  const openEngineMenu = (): void => {
    setEngineMenuPage(FIRST_ENGINE_MENU_PAGE)
    setModelMenuOpen(true)
  }

  const openEngineSettings = (): void => {
    engineMenu.requestExit()
    openSettings('agent')
  }

  const branchFrom = (messageId: string): void => {
    void window.aster.agent
      .chatBranch(messageId, agent.chatId)
      .then((state) => {
        setActionError(null)
        if (state) setAgent(state)
      })
      .catch((caught: unknown) => setActionError(readableError(caught)))
  }

  const chooseSkill = (name: string): void => {
    // The card owns a run once it starts; switching the dropdown away would hide it mid-run.
    if (runRef.current !== null && runInFlight(runRef.current.phase)) return
    if (name === '') {
      commitDraft({ skill: null, inputs: {} })
      applyRun(null)
      return
    }
    commitDraft({ skill: name, inputs: {} })
    const row = skills.find((entry) => entry.name === name)
    applyRun(row === undefined || (row.inputs?.length ?? 0) === 0 ? null : openSkillRun(row))
  }

  /**
   * Start the card's run.
   *
   * The prompt carries the skill by name (the agent reads its file) plus the filled fields as an input
   * block; typed text, when present, becomes the opening instruction. The composer is cleared only
   * after the prompt was accepted, so a refused start leaves what the person typed where it was.
   */
  const startRun = (): void => {
    const current = runRef.current
    if (current === null || current.phase !== 'collecting' || !canRun || agent.status === 'running') return
    const started = reduceSkillRun(current, { type: 'start', startIndex: agent.messages.length })
    if (started.phase !== 'running') return
    applyRun(started)
    const typed = draftRef.current.text.trim()
    const pairs = skillInputPairs(started.inputs, started.values)
    const opening = typed === '' ? t('runCard.prompt', { name: started.skill }) : typed
    const text =
      pairs.length === 0
        ? opening
        : `${opening}\n\n${t('agent.skillInputsHeader')}\n${pairs.map((entry) => `- ${entry.name}: ${entry.value}`).join('\n')}`
    const attachment = draftRef.current
    setComposerError(null)
    void window.aster.agent
      .prompt({
        text,
        skill: started.skill,
        ...(activeId == null ? {} : { activeTabId: activeId }),
        ...(attachment.images.length === 0
          ? {}
          : { images: attachment.images.map(({ mediaType, data }) => ({ mediaType, data })) }),
        ...(attachment.references.length === 0 ? {} : { references: attachment.references })
      })
      .then((result) => {
        if (result?.accepted === false) {
          dispatchRun({ type: 'failed', error: t('runCard.startFailed') })
          return
        }
        void window.aster.draftMedia.clear(chatKeyRef.current ?? 'new').catch(() => undefined)
        const next = { ...emptyDraft(), scrollTop: scrollRef.current?.scrollTop ?? 0 }
        saveDraft(chatKeyRef.current, next, storage)
        applyDraft(next)
        stickRef.current = true
      })
      .catch((caught: unknown) => dispatchRun({ type: 'failed', error: readableError(caught) }))
  }

  /** Stop, or put the card away while it is still collecting. */
  const cancelRun = (): void => {
    const current = runRef.current
    if (current === null) return
    if (current.phase === 'collecting') {
      closeRun()
      return
    }
    if (current.phase !== 'running') return
    dispatchRun({ type: 'cancel' })
    void window.aster.agent.stop().catch(() => setActionError(t('runCard.stopFailed')))
    // The stop may have found nothing to stop (it just finished); the card still ends cancelled.
    if (agent.status !== 'running') dispatchRun({ type: 'stopped' })
  }

  /** Put the card away. Refused mid-run: hiding it would leave a run with no way back. */
  const closeRun = (): void => {
    const current = runRef.current
    if (current !== null && (current.phase === 'running' || current.phase === 'cancelling')) return
    applyRun(null)
    if (draftRef.current.skill !== null) commitDraft({ skill: null, inputs: {} })
  }

  const submit = (): void => {
    // The send button is only the visible half of the gate; Enter reaches this function directly, so
    // the check lives here and the four disabled/placeholder branches only keep the screen honest.
    if (!canRun) return
    if (runRef.current?.phase === 'collecting') {
      startRun()
      return
    }
    const current = draftRef.current
    const typed = current.text.trim()
    if (!typed) return
    const skillRow = current.skill === null ? undefined : skills.find((entry) => entry.name === current.skill)
    const supplied = current.skill === null
      ? []
      : (skillRow?.inputs ?? [])
          .map((input) => ({ name: input.name, value: current.inputs[input.name]?.trim() ?? '' }))
          .filter((entry) => entry.value !== '')
    const text = supplied.length === 0
      ? typed
      : `${typed}\n\n${t('agent.skillInputsHeader')}\n${supplied.map((entry) => `- ${entry.name}: ${entry.value}`).join('\n')}`
    const request = {
      text,
      ...(activeId == null ? {} : { activeTabId: activeId }),
      ...(current.images.length === 0
        ? {}
        : { images: current.images.map(({ mediaType, data }) => ({ mediaType, data })) }),
      ...(current.references.length === 0 ? {} : { references: current.references }),
      ...(current.skill ? { skill: current.skill } : {})
    }
    runSend(() =>
      window.aster.agent
        .prompt(request)
        .then((result) => {
          if (result?.accepted === false) return
          const sentKey = chatKeyRef.current ?? 'new'
          void window.aster.draftMedia.clear(sentKey).catch(() => undefined)
          const scrollTop = scrollRef.current?.scrollTop ?? 0
          const next = { ...emptyDraft(), scrollTop }
          saveDraft(chatKeyRef.current, next, storage)
          applyDraft(next)
          stickRef.current = true
          setComposerError(null)
        })
        .catch((caught: unknown) => setComposerError(readableError(caught)))
    )
  }

  const labelForEffort = (value: string): string => {
    const key = effortLabelKey(value)
    return key === null ? value : t(key)
  }

  const currentModel = agent.engines === undefined
    ? undefined
    : agent.engineId === undefined || agent.model === ''
      ? undefined
      : modelInfoOf(agent.engines, { engineId: agent.engineId, model: agent.model })
  const unknownEffort = agent.effort !== undefined && currentModel !== undefined
    && !currentModel.effortLevels.includes(agent.effort)

  // The model each engine was last used on, written by main after a switch that succeeded.
  const lastUsedModels = settings?.engineModels
  // The pill names the runner, then the model. The runner is the fact that was invisible before:
  // "deepseek-v4.1-flash" alone cannot tell you whether it ran in-app or through a CLI. The pill uses
  // the short name (four strings must fit at 100%); the menu keeps the full name.
  const currentEngineLabel = engineLabel(agent.engineId, agent.engineName, t)
  // The pill and the footer read the same fact through the same composition; only the "no model yet"
  // fallback differs (the pill keeps the configured provider model, the footer says 未连接).
  const currentPillModel = agent.model || settings?.provider.model || ''
  const currentModelLabel = modelLabel(currentModel, currentPillModel, t)
  const currentPillText = engineModelLine(
    agent.engineId,
    agent.engineName,
    currentModel,
    currentPillModel,
    settings?.provider.model || '',
    t
  )
  // The menu is one engine's models at a time. `otherEngines` is the only place another runner may be
  // named, and it never contains the one already on screen.
  const switchBlocked = !canSwitchEngine(agent.status)
  const menuEngine = menuModelsEngine(agent.engines ?? [], agent.engineId, engineMenuPage)
  const otherEngines = menuOtherEngines(agent.engines ?? [], agent.engineId)

  // One model-list renderer for both pages. Effort belongs to the open conversation's active model, so
  // a submenu engine never gets an effort row: the switch itself drops effort, and offering levels for
  // a model that is not running yet would look like a setting already in force.
  //
  // Rows are grouped by brand because the gateway lists twelve models with nothing but their ids to
  // tell them apart. A model whose prefix this build does not know renders above the first header
  // with no header of its own - never under a made-up 「其他」.
  const engineModelRows = (engine: EngineInfo, showEffort: boolean): ReactNode =>
    groupModelsByBrand(engine.models).map((section) => (
      <Fragment key={section.brand ?? 'unknown'}>
        {section.brand === null ? null : <div className="engine-brand-head">{section.brand}</div>}
        {section.models.map((model) => {
          const active = agent.engineId === engine.id && agent.model === model.id
          // One tag per row, at most. On the engine's own default model 「上次」 carries nothing a
          // click would act on: the row is where a click already lands, and on a CLI whose default
          // model is named 「默认」 it reads as two tags on one name. Non-default rows keep it - there
          // it is what tells one of several models apart.
          const tag = modelRowTag(model, lastUsedModels?.[engine.id])
          return (
            <div key={model.id}>
              <button
                className={`engine-model${active ? ' active' : ''}`}
                disabled={engine.state !== 'ready' || switchBlocked}
                onClick={() => switchTo(engine.id, model.id)}
                type="button"
              >
                <span className="engine-model-name">{modelLabel(model, model.name, t)}</span>
                {tag === 'default' ? <span className="engine-tag">{t('agent.engineDefaultTag')}</span> : null}
                {tag === 'last' ? <span className="engine-tag">{t('agent.engineLastTag')}</span> : null}
              </button>
              {active && showEffort && model.effortLevels.length > 0 ? (
                <div className="effort-row">
                  <button
                    className={`effort-option${agent.effort === undefined ? ' active' : ''}`}
                    disabled={switchBlocked}
                    onClick={() => switchTo(engine.id, model.id, null)}
                    type="button"
                  >
                    {t('agent.effortDefault')}
                  </button>
                  {model.effortLevels.map((level) => (
                    <button
                      className={`effort-option${agent.effort === level ? ' active' : ''}`}
                      disabled={switchBlocked}
                      key={level}
                      onClick={() => switchTo(engine.id, model.id, level)}
                      type="button"
                    >
                      {labelForEffort(level)}
                    </button>
                  ))}
                  {unknownEffort && agent.effort !== undefined ? (
                    <span className="effort-chip" title={t('agent.effortUnsupported')}>
                      {agent.effort}
                    </span>
                  ) : null}
                </div>
              ) : null}
            </div>
          )
        })}
      </Fragment>
    ))

  // Two reasons, in the order the person would hit them: a run in flight cannot be abandoned by
  // starting a chat, and an empty conversation has nothing to leave behind.
  const newChatReason =
    agent.status === 'running'
      ? t('agent.switchWhileRunning')
      : agent.messages.length === 0
        ? t('agent.newChatEmpty')
        : undefined

  const statusText = agent.status === 'running'
    ? t('agent.working')
    : agent.status === 'error'
      ? t('agent.needsAttention')
      : canRun
        ? t('agent.ready')
        : t('agent.connectModel')

  return (
    <aside
      aria-label={t('agent.panelLabel')}
      className={`agent-panel${leaving ? ' leaving' : ''}`}
      onAnimationEnd={onAnimationEnd}
    >
      <header className="agent-head">
        <span className={`status-dot ${agent.status}`} />
        <div className="agent-title">
          <strong>{agent.chatName ?? t('agent.panelLabel')}</strong>
          <span>
            {settings?.provider.hasKey ? (
              statusText
            ) : (
              <button className="agent-model-link" onClick={() => setSettingsOpen(true)} type="button">
                {statusText}
              </button>
            )}
            {agent.effortAdjusted ? <small className="effort-note">{t('agent.effortAdjusted')}</small> : null}
            {currentModel !== undefined && currentModel.effortLevels.length === 0 && agent.effort !== undefined ? (
              <small className="effort-note">{t('agent.effortUnsupported')}</small>
            ) : null}
          </span>
        </div>
        {/* One click is a new conversation; the history button beside it is for switching, not for
            this. Disabled, with the reason in data-disabled-reason, while a run is in flight (the same
            rule the dialog's New button uses) and on a conversation that has nothing in it yet - a
            second click there would only make another empty one. */}
        <button
          aria-label={t('agent.newChat')}
          className="icon-button"
          data-disabled-reason={newChatReason}
          disabled={newChatReason !== undefined}
          onClick={() => {
            void window.aster.agent
              .chatNew()
              .then((state) => applyChatChange({ setAgent, setChats }, state))
              .catch(() => undefined)
          }}
          title={t('agent.newChat')}
          type="button"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4z" /></svg>
        </button>
        <button
          aria-label={t('agent.conversations')}
          className="icon-button"
          onClick={() => setChatListOpen(true)}
          title={t('agent.conversations')}
          type="button"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>
        </button>
        <button
          aria-label={t('agent.settings')}
          className="icon-button"
          onClick={() => setSettingsOpen(true)}
          title={t('agent.settings')}
          type="button"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.1-1.55 1.7 1.7 0 0 0-1.88.34l-.06.06a2 2 0 1 1-2.82-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 8.9a1.7 1.7 0 0 0-.34-1.88l-.06-.06a2 2 0 1 1 2.82-2.82l.06.06A1.7 1.7 0 0 0 8.9 4.6 1.7 1.7 0 0 0 10 3.05V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.88-.34l.06-.06a2 2 0 1 1 2.83 2.82l-.06.06A1.7 1.7 0 0 0 19.4 9c.24.57.8.96 1.42 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1z" /></svg>
        </button>
      </header>

      <div className="chat" onScroll={onScroll} ref={scrollRef}>
        {agent.messages.length === 0 ? (
          <div className="empty-chat">
            <div className="empty-mark"><SparkIcon /></div>
            {t('agent.emptyIntro')}
            {welcome.skills.length > 0 ? (
              <div className="welcome-block">
                <span className="welcome-title">{t('welcome.skillsTitle')}</span>
                <div className="welcome-chips">
                  {welcome.skills.map((skill) => (
                    <button
                      className="welcome-chip"
                      key={skill.name}
                      onClick={() => chooseSkill(skill.name)}
                      title={skill.description}
                      type="button"
                    >
                      {skill.icon !== undefined ? <img alt="" className="welcome-icon" src={skill.icon} /> : null}
                      {skill.name}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            {welcome.suggestions.length > 0 ? (
              <div className="welcome-block">
                <span className="welcome-title">{t('welcome.frequentTitle')}</span>
                <div className="welcome-chips">
                  {welcome.suggestions.map((suggestion) => (
                    <button
                      className="welcome-chip"
                      key={`${suggestion.skillName}:${suggestion.text}`}
                      onClick={() => commitDraft({ text: suggestion.text, skill: null })}
                      type="button"
                    >
                      {suggestion.text}
                    </button>
                  ))}
                </div>
              </div>
            ) : null}
            <div className="welcome-chips welcome-starters">
              {welcome.starters.map((starter) => (
                <button
                  className="welcome-chip"
                  key={starter.id}
                  onClick={() => commitDraft({ text: t(starter.key), skill: null })}
                  type="button"
                >
                  {t(starter.key)}
                </button>
              ))}
            </div>
          </div>
        ) : (
          agent.messages.map((message) => {
            if (message.kind === 'engine-switch') {
              return (
                <div className="agent-divider" key={message.id}>
                  <span>{t('agent.switchedTo', { engine: message.engineName ?? message.engineId ?? '', model: message.model ?? '' })}</span>
                  {message.omitted ? <small>{t('agent.switchOmitted', { count: message.omitted })}</small> : null}
                </div>
              )
            }
            if (message.kind === 'skill-question') {
              return <SkillQuestionCard
                key={message.id}
                message={message}
                enter={entering.has(message.id)}
                onState={(state) => { if (state) setAgent(state) }}
                onError={setActionError}
              />
            }
            if (message.kind === 'skill-saved') {
              return <SkillSavedCard
                key={message.id}
                message={message}
                enter={entering.has(message.id)}
                onState={(state) => { if (state) setAgent(state) }}
                onError={setActionError}
              />
            }
            if (message.role === 'tool') return <PersistedToolRow key={message.id} message={message} enter={entering.has(message.id)} />
            const replyOffer = message.role === 'assistant' ? offerForReply(suggestions, agent.chatId, message.id) : undefined
            return (
              <article className={`message ${message.role}${entering.has(message.id) ? ' message-enter' : ''}`} key={message.id}>
                <div className="message-body">
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    components={{ td: MarkdownTableCell, th: MarkdownTableHeader }}
                  >{message.text}</ReactMarkdown>
                  {replyOffer !== undefined && agent.chatId !== undefined ? (
                    <ReplyOfferCard
                      chatId={agent.chatId}
                      offer={replyOffer}
                      onState={(state) => { if (state) setAgent(state) }}
                      onDismiss={(view) => { if (view) setSuggestions(view) }}
                      onError={setActionError}
                    />
                  ) : null}
                  {message.skill ? <span className="message-chip">{t('agent.skillChip', { name: message.skill })}</span> : null}
                  {message.references && message.references.length > 0 ? (
                    <div className="message-chips">
                      {message.references.map((reference) => (
                        <span className="message-chip" key={reference.url} title={reference.url}>{reference.title}</span>
                      ))}
                    </div>
                  ) : null}
                  {message.images && message.images.length > 0 ? (
                    <div className="message-images">
                      {message.images.map((image, index) => (
                        <img
                          alt={t('agent.imageAlt', { index: index + 1 })}
                          key={`${message.id}-${index}`}
                          src={`data:${image.mediaType};base64,${image.data}`}
                        />
                      ))}
                    </div>
                  ) : null}
                </div>
                {message.role === 'assistant' && message.status !== 'running' ? (
                  // Under the reply, not beside every paragraph: a branch starts from the whole answer,
                  // and a control inside the answer's own text would read as part of what was said.
                  <div className="message-actions">
                    <button
                      className="message-branch"
                      onClick={() => branchFrom(message.id)}
                      title={t('agent.branchHint')}
                      type="button"
                    >
                      {t('agent.branch')}
                    </button>
                  </div>
                ) : null}
                {runTabs !== null && runTabs.replyId === message.id
                  ? (() => {
                      const live = runTabs.tabIds.filter((id) => tabs.some((tab) => tab.id === id))
                      return live.length === 0 ? null : <RunTabsOffer replyId={runTabs.replyId} count={live.length} />
                    })()
                  : null}
              </article>
            )
          })
        )}
      </div>

      <PermissionCardView />

      {agent.queue && agent.queue.length > 0 ? (
        <section aria-label={t('agent.queueLabel')} className="agent-queue">
          {agent.queue.map((item) => (
            <div className="queue-item" key={item.id}>
              <span className="queue-tag">{t('agent.queuedTag')}</span>
              <p>{item.text}</p>
              <button
                className="queue-send"
                onClick={() => {
                  void window.aster.agent.sendNow(item.id)
                    .then((state) => {
                      if (state) setAgent(state)
                    })
                    .catch((caught: unknown) => setActionError(readableError(caught)))
                }}
                type="button"
              >
                {t('agent.sendNow')}
              </button>
            </div>
          ))}
        </section>
      ) : null}

      {agent.error ? <div className="agent-error">{agent.error}</div> : null}
      {actionError ? <div className="agent-error">{actionError}</div> : null}
      <div className="composer-wrap">
        <div className="composer">
          {/* The page this message quotes, at the top of the card: the agent is handed these facts,
              so they are what the card shows first. */}
          {draft.references.length > 0 ? (
            <div className="composer-context">
              {draft.references.map((reference) => {
                const icon = tabs.find((tab) => tab.url === reference.url || tab.id === reference.tabId)?.favicon
                return (
                  <span className="context-chip" key={reference.url}>
                    {icon === undefined ? (
                      <span className="context-dot" aria-hidden="true" />
                    ) : (
                      <img alt="" className="context-icon" src={icon} />
                    )}
                    <span className="context-title" title={reference.url}>{reference.title}</span>
                    <button
                      aria-label={t('agent.removeAttachment')}
                      className="chip-remove"
                      onClick={() => commitDraft({ references: draftRef.current.references.filter((entry) => entry.url !== reference.url) })}
                      type="button"
                    >
                      ×
                    </button>
                  </span>
                )
              })}
            </div>
          ) : null}
          {draft.images.length > 0 || draft.skill !== null ? (
            <div className="composer-attachments">
              {draft.images.map((image) => (
                <span className="attachment" key={image.id}>
                  {image.data === '' ? (
                    <span className="attachment-name">{image.name}</span>
                  ) : (
                    <img alt={image.name} src={`data:${image.mediaType};base64,${image.data}`} />
                  )}
                  <button
                    aria-label={t('agent.removeAttachment')}
                    onClick={() => commitDraft({ images: draftRef.current.images.filter((entry) => entry.id !== image.id) })}
                    type="button"
                  >
                    ×
                  </button>
                </span>
              ))}
              {draft.skill !== null ? (
                <span className="attachment chip">
                  <span>{t('agent.skillChip', { name: draft.skill })}</span>
                  <button
                    aria-label={t('agent.removeAttachment')}
                    onClick={() => {
                      commitDraft({ skill: null, inputs: {} })
                      applyRun(null)
                    }}
                    type="button"
                  >
                    ×
                  </button>
                </span>
              ) : null}
            </div>
          ) : null}
          {run !== null ? (
            <SkillRunCard
              disabledReason={
                !canRun
                  ? (failedCli?.reason ?? t('agent.connectNone'))
                  : agent.status === 'running'
                    ? t('runCard.busy')
                    : sending
                      ? t('runCard.starting')
                      : undefined
              }
              dispatch={dispatchRun}
              onCancel={cancelRun}
              onClose={closeRun}
              onRun={startRun}
              run={run}
            />
          ) : null}
          <textarea
            onChange={(event) => commitDraft({ text: event.target.value })}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                submit()
              }
            }}
            placeholder={canRun ? t('agent.composer') : failedCli === undefined ? t('agent.composerNoEngine') : t('agent.composerProbeFailed')}
            title={t('agent.hint')}
            value={draft.text}
          />
          {/* One chip row at 24px: attach, quote, skill, record. The record control used to be a
              full-width bar of its own between the transcript and this card. */}
          <div className="composer-tools">
            <button
              aria-label={t('agent.attachImage')}
              className="tool-button tool-icon"
              onClick={() => fileRef.current?.click()}
              title={t('agent.attachImage')}
              type="button"
            >
              <svg aria-hidden="true" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" viewBox="0 0 24 24"><rect height="14" rx="3" width="16" x="4" y="5" /><path d="m5 16 4-4 3 3 3-4 4 5" /><circle cx="9" cy="9.5" r="1.2" /></svg>
            </button>
            <button
              aria-label={t('agent.referenceTab')}
              className="tool-button tool-icon"
              data-disabled-reason={activeTab === undefined ? t('pins.noPage') : undefined}
              disabled={activeTab === undefined}
              onClick={addReference}
              title={t('agent.referenceTab')}
              type="button"
            >
              <span aria-hidden="true" className="tool-at">@</span>
            </button>
            <span className="skill-pill">
              <select
                aria-label={t('agent.skill')}
                className="skill-select"
                disabled={run !== null && runInFlight(run.phase)}
                onChange={(event) => chooseSkill(event.target.value)}
                value={draft.skill ?? ''}
              >
                <option value="">{t('agent.skillNone')}</option>
                {draft.skill !== null && !skills.some((entry) => entry.name === draft.skill) ? (
                  <option value={draft.skill}>{draft.skill}</option>
                ) : null}
                {skills.map((entry) => (
                  <option key={entry.name} value={entry.name}>{entry.name}</option>
                ))}
              </select>
              <svg aria-hidden="true" className="skill-caret" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.8" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6" /></svg>
            </span>
            <SkillRecorderPanel available={agent.messages.length > 0} />
            <input
              accept="image/*"
              hidden
              multiple
              onChange={(event) => {
                void pickImages(event.target.files)
                event.target.value = ''
              }}
              ref={fileRef}
              type="file"
            />
          </div>
          {/* One baseline: the model picker and the round send on the right. The picker is the
              header's old link, moved to where the message is written. */}
          <div className="composer-actions">
            <div className="composer-submit">
              <StopButton
                label={t('agent.stop')}
                onStop={() => void window.aster.agent.stop()}
                running={agent.status === 'running'}
              />
              {(agent.engines ?? []).some((engine) => engine.state === 'ready') ? (
                <span className="composer-model">
                  <button
                    aria-expanded={modelMenuOpen}
                    aria-label={t('agent.modelMenu')}
                    className="model-pill"
                    onClick={() => (modelMenuOpen ? engineMenu.requestExit() : openEngineMenu())}
                    title={`${currentEngineLabel} · ${currentModelLabel}`}
                    type="button"
                  >
                    <span className="model-name">{currentPillText}</span>
                    {agent.effort === undefined ? null : (
                      <span className="model-effort">{unknownEffort ? agent.effort : labelForEffort(agent.effort)}</span>
                    )}
                    <ChevronDown aria-hidden="true" className="model-caret" size={16} />
                  </button>
                  {engineMenu.mounted ? (
                    <div
                      className={`engine-menu${engineMenu.leaving ? ' leaving' : ''}`}
                      onAnimationEnd={engineMenu.onAnimationEnd}
                      role="menu"
                    >
                      {switchBlocked ? (
                        <p className="engine-switch-note">{t('agent.engineSwitchAfterReply')}</p>
                      ) : null}
                      {engineMenuPage.kind === 'engines' ? (
                        <>
                          <button
                            className="engine-model engine-menu-nav"
                            onClick={() => setEngineMenuPage(FIRST_ENGINE_MENU_PAGE)}
                            type="button"
                          >
                            <span aria-hidden="true" className="engine-menu-arrow">‹</span>
                            <span className="engine-model-name">{t('agent.engineMenuBack')}</span>
                          </button>
                          {otherEngines.map((engine) => (
                            <button
                              className="engine-model"
                              disabled={switchBlocked}
                              key={engine.id}
                              onClick={() => setEngineMenuPage({ kind: 'models', engineId: engine.id })}
                              type="button"
                            >
                              <EngineMark engineId={engine.id} />
                              <span className="engine-model-name">{engineLabel(engine.id, engine.name, t)}</span>
                              <span aria-hidden="true" className="engine-menu-arrow">›</span>
                            </button>
                          ))}
                        </>
                      ) : (
                        <>
                          {engineMenuPage.engineId === null ? null : (
                            <button
                              className="engine-model engine-menu-nav"
                              onClick={() => setEngineMenuPage({ kind: 'engines' })}
                              type="button"
                            >
                              <span aria-hidden="true" className="engine-menu-arrow">‹</span>
                              <span className="engine-model-name">{t('agent.engineMenuBack')}</span>
                            </button>
                          )}
                          {menuEngine === undefined ? null : (
                            <div className="engine-group">
                              <div className="engine-group-head">
                                <EngineMark engineId={menuEngine.id} />
                                <strong>{engineLabel(menuEngine.id, menuEngine.name, t)}</strong>
                                {menuEngine.state === 'ready' ? null : (
                                  <small>
                                    {menuEngine.state === 'unavailable'
                                      ? t('agent.engineUnavailable')
                                      : t('agent.engineNeedsConfig')}
                                  </small>
                                )}
                              </div>
                              {engineMenuPage.engineId === null && otherEngines.length > 0 ? (
                                <button
                                  className="engine-model engine-menu-nav"
                                  disabled={switchBlocked}
                                  onClick={() => setEngineMenuPage({ kind: 'engines' })}
                                  type="button"
                                >
                                  <span className="engine-model-name">{t('agent.engineSwitchTo')}</span>
                                  <span aria-hidden="true" className="engine-menu-arrow">›</span>
                                </button>
                              ) : null}
                              {engineModelRows(menuEngine, engineMenuPage.engineId === null)}
                            </div>
                          )}
                        </>
                      )}
                      <div className="engine-menu-foot">
                        <button className="engine-model engine-manage" onClick={openEngineSettings} type="button">
                          {t('agent.engineManage')}
                        </button>
                      </div>
                    </div>
                  ) : null}
                </span>
              ) : null}
              <button
                aria-label={agent.status === 'running' ? t('agent.queueSend') : t('agent.send')}
                className="send"
                data-disabled-reason={
                  !canRun
                    ? (failedCli?.reason ?? t('agent.connectNone'))
                    : run?.phase === 'collecting'
                      ? missingRunInputs.length > 0
                        ? t('agent.skillInputsMissing')
                        : undefined
                      : !draft.text.trim()
                        ? t('agent.typeFirst')
                        : undefined
                }
                disabled={
                  !canRun ||
                  sending ||
                  (run?.phase === 'collecting' ? missingRunInputs.length > 0 : !draft.text.trim())
                }
                onClick={submit}
                title={agent.status === 'running' ? t('agent.queueSend') : t('agent.send')}
                type="button"
              >
                <svg aria-hidden="true" fill="none" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="2" viewBox="0 0 24 24"><path d="M12 19V6m0 0-6 6m6-6 6 6" /></svg>
              </button>
            </div>
          </div>
          {agent.selectionProvisional ? (
            <p className="selection-provisional">
              {t('agent.selectionProvisional', { engine: currentEngineLabel, model: currentModelLabel })}
            </p>
          ) : null}
        </div>
        {composerError ? <p className="chat-error">{composerError}</p> : null}
      </div>
      <ChatListDialog />
    </aside>
  )
}

/** A skill-save question: one point only the person can settle, with the answer the assistant suggests. */
/**
 * Under a reply: the tabs its run opened, as one decision. The count is read from the live tab list, so
 * a tab closed by hand disappears from the offer instead of leaving a number that promises more.
 */
function RunTabsOffer({ replyId, count }: { replyId: string; count: number }): React.ReactElement {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const answer = (channel: 'close' | 'keep'): void => {
    if (busy) return
    setBusy(true)
    if (channel === 'keep') {
      void window.aster.agent.keepRunTabs(replyId).catch(() => undefined).finally(() => setBusy(false))
      return
    }
    void window.aster.agent
      .closeRunTabs(replyId)
      .then((result) => {
        if (result.closed === 0) return
        const shell = useShell.getState()
        shell.showToast(t('runTabs.closed', { count: result.closed }), {
          label: t('toast.undo'),
          run: async () => {
            for (const item of result.restorable) {
              await window.aster.tabs.create({ url: item.url, active: false }).catch(() => undefined)
            }
          }
        })
      })
      .catch(() => useShell.getState().showToast(t('runTabs.failed')))
      .finally(() => setBusy(false))
  }
  return (
    <div className="run-tabs-offer">
      <button disabled={busy} onClick={() => answer('close')} type="button">
        {t('runTabs.close', { count })}
      </button>
      <button disabled={busy} onClick={() => answer('keep')} type="button">
        {t('runTabs.keep')}
      </button>
    </div>
  )
}

function SkillQuestionCard({
  message,
  enter,
  onState,
  onError
}: {
  message: AgentMessage
  /** True only for a message appended after this transcript was on screen; see message-arrival.ts. */
  enter: boolean
  onState: (state: AgentState | null) => void
  onError: (text: string) => void
}) {
  const t = useTranslate()
  const raw = message.result
  const fields = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const question = typeof fields.question === 'string' ? fields.question : ''
  const suggested = typeof fields.suggested === 'string' ? fields.suggested : ''
  const [answer, setAnswer] = useState(suggested)
  const [busy, setBusy] = useState(false)
  return (
    <article className={`message assistant skill-card${enter ? ' message-enter' : ''}`}>
      <div className="message-body">
        <p className="skill-card-title">{t('suggestions.questionIntro')}</p>
        <p>{question}</p>
        {suggested !== '' ? (
          <button className="welcome-chip" onClick={() => setAnswer(suggested)} type="button">
            {t('suggestions.useSuggested')}: {suggested}
          </button>
        ) : null}
        <div className="skill-card-answer">
          <input
            onChange={(event) => setAnswer(event.target.value)}
            placeholder={t('suggestions.answerPlaceholder')}
            value={answer}
          />
          <button
            className="skills-button"
            disabled={busy || answer.trim() === ''}
            onClick={() => {
              setBusy(true)
              void window.aster.skills
                .answerSkill({ messageId: message.id, answer: answer.trim() })
                .then((state) => {
                  if (state) onState(state)
                })
                .catch(() => onError(t('suggestions.saveFailed')))
                .finally(() => setBusy(false))
            }}
            type="button"
          >
            {t('skills.save')}
          </button>
        </div>
      </div>
    </article>
  )
}

/** A saved skill, in the conversation: what was written, with Edit and Undo. */
function SkillSavedCard({
  message,
  enter,
  onState,
  onError
}: {
  message: AgentMessage
  /** True only for a message appended after this transcript was on screen; see message-arrival.ts. */
  enter: boolean
  onState: (state: AgentState | null) => void
  onError: (text: string) => void
}) {
  const t = useTranslate()
  const raw = message.result
  const fields = typeof raw === 'object' && raw !== null && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {}
  const name = typeof fields.name === 'string' ? fields.name : ''
  const content = typeof fields.content === 'string' ? fields.content : ''
  const previous = typeof fields.previous === 'string' ? fields.previous : null
  const action = fields.action === 'updated' ? 'updated' : 'created'
  const explanation = typeof fields.explanation === 'string' ? fields.explanation : ''
  // A save that had to pick another folder says so: the name above is not the one that was asked for, and
  // "why is it -2" is exactly the question a person would otherwise carry to the folder.
  const renamed = fields.renamedFrom === true
  const undone = fields.undone === true
  const edited = fields.edited === true
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState(content)
  const [busy, setBusy] = useState(false)
  return (
    <article className={`message assistant skill-card${enter ? ' message-enter' : ''}`}>
      <div className="message-body">
        <p className="skill-card-title">
          {action === 'updated' ? t('suggestions.skillUpdated') : t('suggestions.skillSaved')} · <strong>{name}</strong>
          {undone ? <span className="skills-status"> · {t('suggestions.undone')}</span> : null}
        </p>
        {renamed ? <p>{t('suggestions.skillRenamed', { name })}</p> : null}
        {explanation !== '' ? <p>{explanation}</p> : null}
        {editing ? (
          <>
            <textarea
              className="skills-textarea"
              onChange={(event) => setDraft(event.target.value)}
              spellCheck={false}
              value={draft}
            />
            <div className="skill-card-answer">
              <button
                className="skills-button"
                disabled={busy || draft.trim() === ''}
                onClick={() => {
                  setBusy(true)
                  void window.aster.skills
                    .editSkill({ messageId: message.id, content: draft })
                    .then((state) => {
                      if (state) onState(state)
                      setEditing(false)
                    })
                    .catch(() => onError(t('suggestions.editFailed')))
                    .finally(() => setBusy(false))
                }}
                type="button"
              >
                {t('skills.save')}
              </button>
              <button className="skills-button" onClick={() => { setDraft(content); setEditing(false) }} type="button">
                {t('skills.market.cancel')}
              </button>
            </div>
          </>
        ) : (
          <div className="skill-card-actions">
            <button className="skills-button" disabled={undone} onClick={() => setEditing(true)} type="button">
              {t('suggestions.edit')}
            </button>
            <button
              className="skills-button"
              disabled={busy || undone}
              onClick={() => {
                setBusy(true)
                void window.aster.skills
                  .undoSkill(message.id)
                  .then((state) => {
                    if (state) onState(state)
                  })
                  .catch(() => onError(t('suggestions.undoFailed')))
                  .finally(() => setBusy(false))
              }}
              type="button"
            >
              {t('suggestions.undo')}
            </button>
            {edited ? <span className="skills-status">{t('suggestions.editSaved')}</span> : null}
          </div>
        )}
        {previous === null && !undone ? <span className="skills-status">{t('skills.market.addedLabel')}</span> : null}
      </div>
    </article>
  )
}

/** The offer under a reply: what was noticed, save it, or not. */
function ReplyOfferCard({
  offer,
  chatId,
  onState,
  onDismiss,
  onError
}: {
  offer: SuggestionOffer
  chatId: string
  onState: (state: AgentState | null) => void
  onDismiss: (view: SkillSuggestionsView | null) => void
  onError: (text: string) => void
}) {
  const t = useTranslate()
  const [busy, setBusy] = useState(false)
  const [pick, setPick] = useState<SchedulePick>(NO_SCHEDULE)
  /**
   * Write the skill, and (for Try) run it once.
   *
   * The card is the one place where the saved skill's own card exists, so Undo stays there: a toast that
   * deleted the file would be wrong when the writer updated an existing skill, and the saved card already
   * knows which of the two it did.
   */
  const take = (tried: boolean): void => {
    setBusy(true)
    const schedule = pickToSchedule(pick)
    void window.aster.skills
      .saveFromChat({ offerId: offer.id, chatId, ...(schedule === undefined ? {} : { schedule }) })
      .then((state) => {
        if (state) onState(state)
        if (!tried) return
        const outcome = saveOutcome(state)
        if (outcome.kind === 'saved') {
          void runSavedSkill(outcome.name, t('runCard.prompt', { name: outcome.name })).catch(() => {
            onError(t('skills.offer.runFailed'))
          })
        }
      })
      .catch(() => onError(t('suggestions.saveFailed')))
      .finally(() => setBusy(false))
  }
  return (
    <div className="reply-offer">
      <span className="reply-offer-why">{offerWhy(t, offer, dayOf)}</span>
      <span className="reply-offer-text" title={offer.text}>{t('skills.noticed.quote', { text: offer.text })}</span>
      <SkillSchedulePicker disabled={busy} onChange={setPick} pick={pick} />
      <button className="skills-button" disabled={busy} onClick={() => take(true)} type="button">
        {t('skills.offer.tryIt')}
      </button>
      <button className="skills-action" disabled={busy} onClick={() => take(false)} type="button">
        {t('skills.offer.save')}
      </button>
      <button
        className="skills-action"
        onClick={() => {
          void window.aster.skills.dismissSuggestion(offer.id).then((view) => onDismiss(view)).catch(() => undefined)
        }}
        type="button"
      >
        {t('skills.offer.dismiss')}
      </button>
    </div>
  )
}
