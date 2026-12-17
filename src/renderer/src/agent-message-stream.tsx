/**
 * The reply stream: dividers, skill cards, tool rows and markdown replies, in one place.
 *
 * What moved is only the rendering: every value it reads from the panel's state arrives as a prop, so the
 * panel still owns the conversation, the arrivals and the two error sinks, and this file owns what a
 * message looks like. A straight lift would have made the stream read a state object it no longer owned.
 */
import ReactMarkdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { MarkdownTableCell, MarkdownTableHeader } from './agent-panel-parts'
import { PersistedToolRow } from './tool-row'
import { ReplyOfferCard, RunTabsOffer, SkillQuestionCard, SkillSavedCard } from './agent-cards'
import { offerForReply } from '../../shared/skill-suggestions'
import type { BrowserNote } from '../../shared/browser-note'
import { browserNoteText } from './copy/browser-note'
import { useLanguage } from './use-i18n'

export function MessageStream({ messages, chatId, entering, suggestions, runTabs, tabs, t, onState, onError, onDismissSuggestions, onBranch, readOnlyReason }: {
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
  return (
    <>
      {

          messages.map((message) => {
            if (message.kind === 'browser-note') {
              return (
                <div className="agent-divider" key={message.id}>
                  <span>{browserNoteText(language, message.result as BrowserNote)}</span>
                </div>
              )
            }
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
                onState={(state) => { if (state) onState(state) }}
                onError={onError}
              />
            }
            if (message.kind === 'skill-saved') {
              return <SkillSavedCard
                key={message.id}
                message={message}
                enter={entering.has(message.id)}
                onState={(state) => { if (state) onState(state) }}
                onError={onError}
              />
            }
            if (message.role === 'tool') return <PersistedToolRow key={message.id} message={message} enter={entering.has(message.id)} />
            const replyOffer = message.role === 'assistant' ? offerForReply(suggestions, chatId, message.id) : undefined
            return (
              <article className={`message ${message.role}${entering.has(message.id) ? ' message-enter' : ''}`} key={message.id}>
                <div className="message-body">
                  <ReactMarkdown
                    remarkPlugins={[remarkGfm]}
                    components={{ td: MarkdownTableCell, th: MarkdownTableHeader }}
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
                {runTabs !== null && runTabs.replyId === message.id
                  ? (() => {
                      const live = runTabs.tabIds.filter((id: number) => tabs.some((tab) => tab.id === id))
                      return live.length === 0 ? null : <RunTabsOffer replyId={runTabs.replyId} count={live.length} />
                    })()
                  : null}
              </article>
            )
          })
      }
    </>
  )
}
