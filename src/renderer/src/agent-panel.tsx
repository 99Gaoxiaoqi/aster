import { useEffect, useRef, useState } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { useShell } from './store'
import { readableError } from './surface-error'
import { PermissionCardView } from './permission-card'
import { SkillRecorderPanel } from './skill-recorder-panel'
import type { AgentMessage, AgentState } from '../../shared/types'

const SparkIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M12 3v5M12 16v5M3 12h5M16 12h5M7.5 7.5l3 3M13.5 13.5l3 3M16.5 7.5l-3 3M10.5 13.5l-3 3" /></svg>
)

function toolLabel(name: string): string {
  if (name === 'list_tabs') return 'Looking at tabs'
  if (name === 'read_tab') return 'Reading page'
  if (name === 'screenshot_tab') return 'Looking at layout'
  if (name === 'open_tab') return 'Opening a tab'
  if (name === 'navigate_tab') return 'Navigating'
  if (name === 'close_tab') return 'Closing a tab'
  if (name === 'confirm_action') return 'Asking permission'
  if (name === 'fetch_page') return 'Fetching page text'
  if (name === 'list_skills') return 'Checking saved procedures'
  if (name === 'read_skill') return 'Reading a saved procedure'
  return name
}

function screenshotUrl(result: unknown): string | null {
  if (typeof result !== 'object' || result === null || Array.isArray(result)) return null
  const value = (result as Record<string, unknown>).dataUrl
  return typeof value === 'string' && value.startsWith('data:image/') ? value : null
}

function compactJson(value: unknown): string {
  try {
    const text = JSON.stringify(value, null, 2)
    return text.length > 700 ? `${text.slice(0, 700)}…` : text
  } catch {
    return String(value)
  }
}

function ToolMessage({ message }: { message: AgentMessage }) {
  const screenshot = screenshotUrl(message.result)
  const tool = message.toolName ?? 'tool'
  const heading = toolLabel(tool)
  const statusWord = message.status === 'running' ? 'running' : message.status === 'error' ? 'failed' : 'done'
  const duration = message.endedAt && message.startedAt ? message.endedAt - message.startedAt : null
  const detail = (
    <>
      {message.args && Object.keys(message.args as Record<string, unknown>).length > 0 ? (
        <div className="tool-body">{compactJson(message.args)}</div>
      ) : null}
      {message.text ? <div className="tool-body">{message.text}</div> : null}
      {message.result && !screenshot ? <div className="tool-body">{compactJson(message.result)}</div> : null}
      {screenshot ? <img alt="Tab screenshot" className="tool-screenshot" src={screenshot} /> : null}
    </>
  )
  return (
    <article className={`message tool ${message.status ?? 'done'}`}>
      {/* One line per call, the way a browser reports activity; the detail is behind the
       *  caret rather than laid out as a card. The accessible name on the summary keeps
       *  the exact tool name and status readable to an observer, because the visible
       *  heading is human prose ("Reading page") and cannot identify the tool itself. */}
      <details className="tool-details">
        <summary className="tool-head" aria-label={`${heading} (${tool}, ${statusWord})`}>
          <span className="tool-caret" aria-hidden="true" />
          <span className="tool-name">{heading}</span>
          <span className="tool-status">{statusWord}</span>
          {duration !== null ? <span className="tool-time">{duration} ms</span> : null}
        </summary>
        {detail}
      </details>
    </article>
  )
}

function ChatListDialog() {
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
      <section aria-label="Conversations" className="dialog chat-dialog">
        <div className="chat-dialog-head">
          <div>
            <h2>Conversations</h2>
            <p>Saved locally in Aster. The newest chat opens after restart.</p>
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
            New
          </button>
        </div>

        <div className="chat-list">
          {chats.length === 0 ? <div className="empty-chat">No saved conversations yet.</div> : chats.map((chat) => (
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
                  <button className="primary" type="submit">Save</button>
                  <button className="ghost" onClick={() => setEditingId(null)} type="button">Cancel</button>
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
                      {new Date(chat.updatedAt).toLocaleString()} · {chat.messageCount} messages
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
                      Rename
                    </button>
                    {confirmDeleteId === chat.id ? (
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
                        Confirm
                      </button>
                    ) : (
                      <button className="ghost" onClick={() => setConfirmDeleteId(chat.id)} type="button">
                        Delete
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
          <button className="ghost" onClick={() => setOpen(false)} type="button">Close</button>
        </div>
      </section>
    </div>
  )
}

export function AgentPanel() {
  const agent = useShell((state) => state.agent)
  const settings = useShell((state) => state.settings)
  const activeId = useShell((state) => state.activeId)
  const setSettingsOpen = useShell((state) => state.setSettingsOpen)
  const setChatListOpen = useShell((state) => state.setChatListOpen)
  const [input, setInput] = useState('')
  const scrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight })
  }, [agent.messages])

  const submit = () => {
    const text = input.trim()
    if (!text || agent.status === 'running') return
    setInput('')
    const request = activeId == null
      ? { text }
      : { text, activeTabId: activeId }
    void window.aster.agent.prompt(request)
  }

  const statusText = agent.status === 'running'
    ? 'Working in the browser'
    : agent.status === 'error'
      ? 'Needs attention'
      : agent.configured
        ? 'Ready'
        : 'Connect a model'

  return (
    <aside aria-label="Aster agent" className="agent-panel">
      <header className="agent-head">
        <span className={`status-dot ${agent.status}`} />
        <div className="agent-title">
          <strong>{agent.chatName ?? 'Aster agent'}</strong>
          <span>{settings?.provider.hasKey ? `${settings.provider.model} · ${statusText}` : statusText}</span>
        </div>
        <button
          aria-label="Conversations"
          className="icon-button"
          onClick={() => setChatListOpen(true)}
          title="Conversations"
          type="button"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" /></svg>
        </button>
        <button
          aria-label="Agent settings"
          className="icon-button"
          onClick={() => setSettingsOpen(true)}
          title="Agent settings"
          type="button"
        >
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2"><circle cx="12" cy="12" r="3" /><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.87l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.7 1.7 0 0 0-1.87-.34 1.7 1.7 0 0 0-1 1.55V21a2 2 0 1 1-4 0v-.09a1.7 1.7 0 0 0-1.1-1.55 1.7 1.7 0 0 0-1.88.34l-.06.06a2 2 0 1 1-2.82-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-1.55-1H3a2 2 0 1 1 0-4h.09A1.7 1.7 0 0 0 4.6 8.9a1.7 1.7 0 0 0-.34-1.88l-.06-.06a2 2 0 1 1 2.82-2.82l.06.06A1.7 1.7 0 0 0 8.9 4.6 1.7 1.7 0 0 0 10 3.05V3a2 2 0 1 1 4 0v.09a1.7 1.7 0 0 0 1 1.55 1.7 1.7 0 0 0 1.88-.34l.06-.06a2 2 0 1 1 2.83 2.82l-.06.06A1.7 1.7 0 0 0 19.4 9c.24.57.8.96 1.42 1H21a2 2 0 1 1 0 4h-.09a1.7 1.7 0 0 0-1.51 1z" /></svg>
        </button>
      </header>

      <div className="chat" ref={scrollRef}>
        {agent.messages.length === 0 ? (
          <div className="empty-chat">
            <div className="empty-mark"><SparkIcon /></div>
            Ask Aster to read pages, compare results, or prepare an action. It opens background tabs when it needs its own workspace.
          </div>
        ) : (
          agent.messages.map((message) => {
            if (message.role === 'tool') return <ToolMessage key={message.id} message={message} />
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
      <SkillRecorderPanel />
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
            placeholder={agent.configured ? 'Ask Aster to work in your browser…' : 'Connect a model first'}
            value={input}
          />
          <div className="composer-actions">
            <span className="hint">Enter sends · Shift+Enter adds a line</span>
            {agent.status === 'running' ? (
              <button className="stop" onClick={() => void window.aster.agent.stop()} type="button">Stop</button>
            ) : (
              <button className="send" disabled={!input.trim() || !agent.configured} onClick={submit} type="button">Send</button>
            )}
          </div>
        </div>
      </div>
      <ChatListDialog />
    </aside>
  )
}
