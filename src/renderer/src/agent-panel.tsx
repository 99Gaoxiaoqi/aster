import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useShell } from './store'
import { useTranslate } from './use-i18n'
import { readableError } from './surface-error'
import { PermissionCardView } from './permission-card'
import { SkillRecorderPanel } from './skill-recorder-panel'
import { usePendingAction } from './pending-action'
import type { AgentState } from '../../shared/types'
import { PersistedToolRow } from './tool-row'

const SparkIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v5M12 16v5M3 12h5M16 12h5M7.5 7.5l3 3M13.5 13.5l3 3M16.5 7.5l-3 3M10.5 13.5l-3 3" /></svg>
)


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

  const afterChange = (state: AgentState) => {
    setAgent(state)
    return window.aster.agent.chats().then(setChats)
  }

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

export function AgentPanel() {
  const t = useTranslate()
  const agent = useShell((state) => state.agent)
  const settings = useShell((state) => state.settings)
  const activeId = useShell((state) => state.activeId)
  const setSettingsOpen = useShell((state) => state.setSettingsOpen)
  const setChatListOpen = useShell((state) => state.setChatListOpen)
  const [input, setInput] = useState('')
  const [sending, runSend] = usePendingAction()
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight })
  }, [agent.messages])

  const submit = () => {
    const text = input.trim()
    if (!text || agent.status === 'running' || sending) return
    setInput('')
    const request = activeId == null
      ? { text }
      : { text, activeTabId: activeId }
    // The send button is disabled for the frame the request is in flight: the composer has already
    // cleared, so a second press would otherwise send an empty prompt while the first is starting.
    runSend(() => window.aster.agent.prompt(request).then(() => undefined, () => undefined))
  }

  const statusText = agent.status === 'running'
    ? t('agent.working')
    : agent.status === 'error'
      ? t('agent.needsAttention')
      : agent.configured
        ? t('agent.ready')
        : t('agent.connectModel')

  return (
    <aside aria-label={t('agent.panelLabel')} className="agent-panel">
      <header className="agent-head">
        <span className={`status-dot ${agent.status}`} />
        <div className="agent-title">
          <strong>{agent.chatName ?? t('agent.panelLabel')}</strong>
          {settings?.provider.hasKey ? (
            <span>
              <button
                className="agent-model-link"
                onClick={() => setSettingsOpen(true)}
                title={t('agent.modelSettings')}
                type="button"
              >
                {settings.provider.model}
              </button>
              {' · '}{statusText}
            </span>
          ) : (
            <button className="agent-model-link" onClick={() => setSettingsOpen(true)} type="button">
              {statusText}
            </button>
          )}
        </div>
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

      <div className="chat" ref={scrollRef}>
        {agent.messages.length === 0 ? (
          <div className="empty-chat">
            <div className="empty-mark"><SparkIcon /></div>
            {t('agent.emptyIntro')}
          </div>
        ) : (
          agent.messages.map((message) => {
            if (message.role === 'tool') return <PersistedToolRow key={message.id} message={message} />
            return (
              <article className={`message ${message.role}`} key={message.id}>
                <div className="message-body">
                  <ReactMarkdown remarkPlugins={[remarkGfm]}>{message.text}</ReactMarkdown>
                </div>
              </article>
            )
          })
        )}
      </div>

      <PermissionCardView />
      {/*
        The record control sits under the transcript, not in the header: recording starts when the
        person decides the run they just watched is worth repeating, so it belongs next to the result
        rather than beside the title.
      */}
      <SkillRecorderPanel available={agent.messages.length > 0} />
      {agent.error ? <div className="agent-error">{agent.error}</div> : null}
      <div className="composer-wrap">
        <div className="composer">
          <textarea
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey) {
                event.preventDefault()
                submit()
              }
            }}
            placeholder={agent.configured ? t('agent.composer') : t('agent.composerFirst')}
            value={input}
          />
          <div className="composer-actions">
            <span className="hint">{t('agent.hint')}</span>
            {agent.status === 'running' ? (
              <button className="stop" onClick={() => void window.aster.agent.stop()} type="button">{t('agent.stop')}</button>
            ) : (
              <button
                className="send"
                data-disabled-reason={
                  !agent.configured
                    ? t('agent.connectFirst')
                    : !input.trim()
                      ? t('agent.typeFirst')
                      : undefined
                }
                disabled={!input.trim() || !agent.configured || sending}
                onClick={submit}
                type="button"
              >{t('agent.send')}</button>
            )}
          </div>
        </div>
      </div>
      <ChatListDialog />
    </aside>
  )
}
