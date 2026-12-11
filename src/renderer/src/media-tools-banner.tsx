/**
 * "Preparing the download tools" - the line that turns a 40-100 s silence into a wait with a reason.
 *
 * The measurement behind this file: on a machine that had never downloaded a video, the first click on
 * download installed three programs one after another and said nothing for 39 s before the first one even
 * landed. The person saw a dead button.
 *
 * Nothing here measures anything. Main already publishes `media-tools` with `installing` (tool, bytes
 * received, total) and `error`, and until this file landed the renderer dropped that event on the floor:
 * the progress existed and had no surface. The sentence itself lives in `media-tools-text.ts`, where it can
 * be tested without a DOM; this file is the subscription and the pixels.
 */
import { useEffect, useState, type ReactElement } from 'react'

import type { MediaToolsState } from '../../shared/media'
import { mediaToolsText } from './media-tools-text'
import { useTranslate } from './use-i18n'

export const MediaToolsBanner = (): ReactElement | null => {
  const t = useTranslate()
  const [state, setState] = useState<MediaToolsState | null>(null)

  useEffect(() => {
    // Its own subscription rather than a prop: `onEvent` gives every caller its own listener and its own
    // unsubscribe, so this component can come and go without the app's handler growing a branch for a surface
    // that is only visible during an install.
    const unsubscribe = window.aster.onEvent((event) => {
      if (event.type !== 'media-tools') return
      setState(event.state)
    })
    // The install can start before this mounts (a download from the page with the panel closed), and asking
    // once is cheaper than letting the first install be invisible again.
    void window.aster.media
      .tools()
      .then((snapshot) => setState(snapshot))
      .catch(() => undefined)
    return unsubscribe
  }, [])

  const text = mediaToolsText(state, (key, vars) => t(key, vars))
  if (text === null) return null

  return (
    <div
      role="status"
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '8px 12px',
        fontSize: 'calc(12px * var(--font-scale))',
        color: 'var(--ink)',
        background: 'var(--surface)',
        borderBottom: '1px solid var(--separator)'
      }}
    >
      <span>{text}</span>
    </div>
  )
}
