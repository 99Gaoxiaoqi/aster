/**
 * The parts of the agent panel that had no edges worth keeping them inside it.
 *
 * These four moved out of `agent-panel.tsx` on their own terms: the markdown cell renderers, the image
 * reader, the stop pill and the queue section. None of them reads the panel's state object - the queue
 * section takes what it shows as props - so each could be tested and changed without opening the 1,141
 * line file. The segment table (`docs/agent-panel-segments.md`) records the inbound count that decided
 * this: zero from outside, one or two call sites inside.
 */
import type { ComponentPropsWithoutRef, ReactNode } from 'react'
import { isUrlText, textOf } from './markdown-table'
import { useTranslate } from './use-i18n'
import { useExitWhenClosed } from './use-exit-presence'
import { EngineFailureNote } from './surface-error'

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

export const MarkdownTableCell = ({ node: _node, children, ...rest }: MarkdownCellProps) => (
  <td {...rest} {...markdownCellAttributes(children)}>{children}</td>
)

export const MarkdownTableHeader = ({ node: _node, children, ...rest }: MarkdownCellProps) => (
  <th {...rest} {...markdownCellAttributes(children)}>{children}</th>
)

/** Read one image file as bare base64, or null when the browser could not decode it. */
export const readImage = (file: File): Promise<string | null> => {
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

/**
 * The stop pill, present exactly while a run is.
 *
 * It used to be `{running ? <button/> : null}`: a run that ended made the control the cursor was on
 * vanish on that frame. The presence hook keeps it for one 80ms fade in the slot the send button is
 * about to use, so the swap is seen rather than felt as a miss.
 */
export function StopButton({ running, label, onStop }: {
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

/**
 * Queued messages, plus the failure and error notes that sit under them.
 *
 * It moved as one block because the four things it shows arrive from the same place and are shown in the
 * same slot; splitting them would have meant two components reading the same three fields.
 */
export function QueueSection({ queue, failure, error, actionError, onSendNow }: {
  queue: { id: string; text: string }[] | undefined
  failure: Parameters<typeof EngineFailureNote>[0]['failure'] | null | undefined
  error: string | null | undefined
  actionError: string | null | undefined
  onSendNow: (id: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      {queue && queue.length > 0 ? (
        <section aria-label={t('agent.queueLabel')} className="agent-queue">
          {queue.map((item) => (
            <div className="queue-item" key={item.id}>
              <span className="queue-tag">{t('agent.queuedTag')}</span>
              <p>{item.text}</p>
              <button className="queue-send" onClick={() => onSendNow(item.id)} type="button">
                {t('agent.sendNow')}
              </button>
            </div>
          ))}
        </section>
      ) : null}

      {failure ? <EngineFailureNote failure={failure} /> : error ? <div className="agent-error">{error}</div> : null}
      {actionError ? <div className="agent-error">{actionError}</div> : null}
    </>
  )
}
