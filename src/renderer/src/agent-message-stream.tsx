/**
 * The reply stream: dividers, skill cards, tool rows and markdown replies, in one place.
 *
 * What moved is only the rendering: every value it reads from the panel's state arrives as a prop, so the
 * panel still owns the conversation, the arrivals and the two error sinks, and this file owns what a
 * message looks like. A straight lift would have made the stream read a state object it no longer owned.
 *
 * The stream is memoised at the boundary and each message is its own memo component: the panel re-renders
 * for every keystroke and every menu toggle, while the transcript only re-renders for the message whose
 * content actually changed (see `stabilizeMessages`).
 */
import { memo, useRef } from 'react'
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { MarkdownTableCell, MarkdownTableHeader } from './agent-panel-parts'
import { PersistedToolRow } from './tool-row'
import { ReplyOfferCard, RunTabsOffer, SkillQuestionCard, SkillSavedCard } from './agent-cards'
import { offerForReply } from '../../shared/skill-suggestions'
import type { BrowserNote } from '../../shared/browser-note'
import { browserNoteText } from './copy/browser-note'
import { useLanguage } from './use-i18n'
import type { Language } from './i18n'
import { stabilizeMessages } from './message-stability'

// Built once. Recreating the array/object inside render hands react-markdown new inputs every time and
// breaks the memoisation both this file and the markdown renderer rely on.
const REMARK_PLUGINS = [remarkGfm]
const MARKDOWN_COMPONENTS = { td: MarkdownTableCell, th: MarkdownTableHeader }

interface MessageViewProps {
  message: any
  chatId: string | undefined
  enter: boolean
  replyOffer: ReturnType<typeof offerForReply>
  runTabsCount: number
  t: (key: string, vars?: Record<string, string | number>) => string
  language: Language
  onState: (state: any) => void
  onError: (message: string) => void
  onDismissSuggestions: (view: any) => void
  onBranch: (id: string) => void
  readOnlyReason?: string | undefined
}

/**
 * One message. `memo` is the point: an unchanged message object (same reference, guaranteed by
 * `stabilizeMessages`) skips this component, its react-markdown pass and every child card.
 */
const MessageView = memo(function MessageView({
  message,
  chatId,
  enter,
  replyOffer,
  runTabsCount,
  t,
  language,
  onState,
  onError,
  onDismissSuggestions,
  onBranch,
  readOnlyReason
}: MessageViewProps): React.JSX.Element {
  if (message.kind === 'browser-note') {
    return (
      <div className="agent-divider">
        <span>{browserNoteText(language, message.result as BrowserNote)}</span>
      </div>
    )
  }
  if (message.kind === 'engine-switch') {
    return (
      <div className="agent-divider">
        <span>{t('agent.switchedTo', { engine: message.engineName ?? message.engineId ?? '', model: message.model ?? '' })}</span>
        {message.omitted ? <small>{t('agent.switchOmitted', { count: message.omitted })}</small> : null}
      </div>
    )
  }
  if (message.kind === 'skill-question') {
    return (
      <SkillQuestionCard
        message={message}
        enter={enter}
        onState={(state) => { if (state) onState(state) }}
        onError={onError}
      />
    )
  }
  if (message.kind === 'skill-saved') {
    return (
      <SkillSavedCard
        message={message}
        enter={enter}
        onState={(state) => { if (state) onState(state) }}
        onError={onError}
      />
    )
  }
  return (
    <article className={`message ${message.role}${enter ? ' message-enter' : ''}`}>
      <div className="message-body">
        <ReactMarkdown
          remarkPlugins={REMARK_PLUGINS}
          components={MARKDOWN_COMPONENTS}
        >{message.text}</ReactMarkdown>
        {replyOffer !== undefined && chatId !== undefined ? (
          <ReplyOfferCard
            chatId={chatId}
            offer={replyOffer}
            onState={(state) => { if (state) onState(state) }}
            onDismiss={(view) => { if (view) onDismissSuggestions(view) }}
            onError={onError}
          />
        ) : null}
        {message.skill ? <span className="message-chip">{t('agent.skillChip', { name: message.skill })}</span> : null}
        {message.references && message.references.length > 0 ? (
          <div className="message-chips">
            {message.references.map((reference: { url: string; title: string }) => (
              <span className="message-chip" key={reference.url} title={reference.url}>{reference.title}</span>
            ))}
          </div>
        ) : null}
        {message.images && message.images.length > 0 ? (
          <div className="message-images">
            {message.images.map((image: { mediaType: string; data: string }, index: number) => (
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
            data-disabled-reason={readOnlyReason}
            disabled={readOnlyReason !== undefined}
            onClick={() => onBranch(message.id)}
            title={readOnlyReason ?? t('agent.branchHint')}
            type="button"
          >
            {t('agent.branch')}
          </button>
        </div>
      ) : null}
      {runTabsCount > 0 ? <RunTabsOffer replyId={message.id} count={runTabsCount} /> : null}
    </article>
  )
})

function MessageStreamImpl({ messages, chatId, entering, suggestions, runTabs, tabs, t, onState, onError, onDismissSuggestions, onBranch, readOnlyReason }: {
  messages: any[]
  chatId: string | undefined
  entering: ReadonlySet<string>
  suggestions: Parameters<typeof offerForReply>[0]
  runTabs: { replyId: string; tabIds: number[] } | null
  tabs: { id: number }[]
  t: (key: string, vars?: Record<string, string | number>) => string
  onState: (state: any) => void
  onError: (message: string) => void
  onDismissSuggestions: (view: any) => void
  onBranch: (id: string) => void
  readOnlyReason?: string | undefined
}): React.JSX.Element {
  const language = useLanguage()
  const previous = useRef<readonly any[]>([])
  // Every agent snapshot is a fresh structured clone; reuse the old object when the words did not
  // change so the per-message memo can skip history and only the live reply re-renders.
  const list = stabilizeMessages(previous.current, messages)
  previous.current = list
  return (
    <>
      {
        list.map((message) => {
          if (message.role === 'tool') return <PersistedToolRow key={message.id} message={message} enter={entering.has(message.id)} />
          const replyOffer = message.role === 'assistant' ? offerForReply(suggestions, chatId, message.id) : undefined
          const runTabsCount = runTabs !== null && runTabs.replyId === message.id
            ? runTabs.tabIds.filter((id: number) => tabs.some((tab) => tab.id === id)).length
            : 0
          return (
            <MessageView
              key={message.id}
              message={message}
              chatId={chatId}
              enter={entering.has(message.id)}
              replyOffer={replyOffer}
              runTabsCount={runTabsCount}
              t={t}
              language={language}
              onState={onState}
              onError={onError}
              onDismissSuggestions={onDismissSuggestions}
              onBranch={onBranch}
              readOnlyReason={readOnlyReason}
            />
          )
        })
      }
    </>
  )
}

/** Memoised at the boundary: draft typing and menu state change the panel, not the transcript. */
export const MessageStream = memo(MessageStreamImpl)
