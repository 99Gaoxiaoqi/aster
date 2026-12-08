/**
 * The preview that appears when the mouse rests on a tab.
 *
 * A peek is a picture of a page you cannot see, so it is fetched lazily and once: hovering is a
 * question, and asking it on every mouse move would capture the same page dozens of times per second.
 * The id that was asked for is remembered, not the answer - a tab navigates, and a cached picture of
 * where it used to be is worse than a fresh one arriving a moment later.
 *
 * The card is positioned against the tab that asked for it rather than centred on the window: a
 * preview that appears far from its trigger reads as a different feature.
 */
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { clampPeekTop } from './peek-placement'
import { useExitWhenClosed } from './use-exit-presence'
import { useTranslate } from './use-i18n'

export interface PeekTarget {
  readonly id: number
  readonly title: string
  readonly url: string
  /**
   * Where the tab's top edge is, in viewport coordinates.
   *
   * Only the vertical position comes from the tab: the card cannot follow the tab horizontally without
   * crossing into the page's rectangle, because the tabs live in a 248px column and the card is as wide
   * as that column. So the card is aligned to the tab and stays in the column (`styles.css`, `.peek`).
   */
  readonly rect: { readonly top: number }
}

export interface PeekProps {
  target: PeekTarget | null
  /** Injected so the component can be tested without the bridge. */
  capture: (id: number) => Promise<{ tabId: number; dataUrl: string } | null>
}

export function Peek({ target, capture }: PeekProps): React.ReactElement | null {
  const t = useTranslate()
  const [image, setImage] = useState<string | null>(null)
  /** The capture answered "nothing to show". A placeholder left saying "loading" is a lie. */
  const [failed, setFailed] = useState(false)
  const askedFor = useRef<number | null>(null)
  /**
   * The card outlives `target` by its fade: the parent clears the target the instant the pointer
   * leaves, and a preview that vanished on that frame would not be able to leave. `shown` is the last
   * target the card drew, and the capture below reads it so the exit keeps its picture.
   */
  const [shown, setShown] = useState<PeekTarget | null>(target)
  const card = useRef<HTMLDivElement>(null)
  /**
   * The card's height, measured rather than assumed: it grows when the capture lands (a placeholder is
   * shorter than a picture), and a top clamped against the empty version would put the picture's foot
   * below the window - the vertical half of the bug this fixed horizontally.
   */
  const [cardHeight, setCardHeight] = useState(0)
  const peek = useExitWhenClosed<HTMLDivElement>(target !== null, () => setShown(null), 80)

  useEffect(() => {
    if (target !== null) setShown(target)
  }, [target])

  useEffect(() => {
    if (shown === null) {
      askedFor.current = null
      setImage(null)
      setFailed(false)
      return
    }
    if (askedFor.current === shown.id) return
    askedFor.current = shown.id
    setImage(null)
    setFailed(false)

    let cancelled = false
    void capture(shown.id)
      .then((result) => {
        // The answer is adopted only if this is still the tab being asked about: the mouse can move
        // to a different tab while a slow capture is in flight, and showing the wrong page's picture
        // next to the right page's title is the specific confusion this guards.
        if (cancelled || askedFor.current !== shown.id) return
        setImage(result?.dataUrl ?? null)
        setFailed(result === null)
      })
      .catch(() => {
        if (!cancelled && askedFor.current === shown.id) setFailed(true)
      })

    return () => {
      cancelled = true
    }
  }, [shown, capture])

  // Re-measured whenever the contents can change size, and by observer for anything else (a title that
  // wraps, a slow picture). `max-height` in the stylesheet is the last resort if this never runs.
  useLayoutEffect(() => {
    const element = card.current
    if (element === null) return
    // `offsetHeight`, not the rect: the entrance animation scales the card with a transform, and a rect
    // is the projected size - measuring during those 200ms under-reports the height, and the clamp then
    // leaves a margin nobody chose (3px one hover, 8px the next). Layout height is what this clamp is
    // about: how much room the card takes, not how big it looks mid-animation.
    const measure = (): void => setCardHeight(element.offsetHeight)
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [shown, image, failed])

  if (shown === null) return null

  const top = clampPeekTop(shown.rect.top, cardHeight, window.innerHeight)

  return (
    <div
      ref={card}
      aria-hidden="true"
      className={`peek${peek.leaving ? ' leaving' : ''}`}
      onAnimationEnd={peek.onAnimationEnd}
      style={{ top: `${Math.round(top)}px` }}
    >
      <div className="peek-title">{shown.title}</div>
      <div className="peek-url">{shown.url}</div>
      {image === null ? (
        <div className="peek-placeholder">{failed ? t('peek.unavailable') : t('peek.placeholder')}</div>
      ) : (
        <img alt="" className="peek-image" src={image} />
      )}
    </div>
  )
}
