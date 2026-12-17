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
import { useExitWhenClosed } from './use-exit-presence'


/** The sparkle on an empty conversation; a leaf that moved out with the other parts. */
export const SparkIcon = () => (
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
