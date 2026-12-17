/**
 * The saved-conversation dialog, on its own.
 *
 * It was a top-level function inside agent-panel.tsx because the panel was the only place that opened it.
 * It reads nothing but the shell store and the chat IPC, so its own file costs nothing and keeps the panel
 * from growing every time a chat action is added.
 */
import { useEffect, useState } from 'react'
import type { AgentState, ChatSummary } from '../../shared/types'
import { readableError } from './surface-error'
import { useShell } from './store'
import { useLanguage, useTranslate } from './use-i18n'
import { readOnlyNotice, readOnlyTag } from './copy/agent-readonly'

/**
 * One way to re-read the conversation list after anything that changes it.
 *
 * Shared with the panel's title-bar edit button, which is why it lives here and is exported: a second copy is
 * the one that would drift the day a command starts answering something else.
 */
export const applyChatChange = (
  setters: { setAgent: (state: AgentState) => void; setChats: (chats: ChatSummary[]) => void },
  state: AgentState
): Promise<void> => {
  setters.setAgent(state)
  return window.aster.agent.chats().then(setters.setChats)
}
function ChatListDialog() {
  const t = useTranslate()
  const language = useLanguage()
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
                      {new Date(chat.updatedAt).toLocaleString()} · {t('agent.messageCount', { count: chat.messageCount })}{chat.readOnly === true ? ` · ${readOnlyTag(language)}` : ''}
                    </span>
                    {chat.preview ? <small>{chat.preview}</small> : null}
                  </button>
                  <div className="chat-actions">
                    <button
                      className="ghost"
                      data-disabled-reason={chat.readOnly === true ? readOnlyNotice(language) : undefined}
                      disabled={chat.readOnly === true}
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
                      <button
                        className="ghost"
                        data-disabled-reason={chat.readOnly === true ? readOnlyNotice(language) : undefined}
                        disabled={chat.readOnly === true}
                        onClick={() => setConfirmDeleteId(chat.id)}
                        type="button"
                      >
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
export { ChatListDialog }
