/**
 * The star button and the line it opens under the address bar.
 *
 * Split out of `Topbar`'s 128-line address block because it is the low-coupling half: everything it reads comes
 * from the store, so it takes no props at all except the page it belongs to and the two pieces of Topbar state
 * that describe an edit in progress. `MediaButton` stays here because it sits in the same row and also needs only
 * the active tab.
 */
import { Star } from 'lucide-react'
import { MediaButton } from './media-button'
import { useShell } from './store'
import { useTranslate } from './use-i18n'

export function BookmarkStar({
  pageUrl,
  bookmarkable,
  bookmarked,
  editTitle,
  onEditTitle,
  onToggle,
  onSaveTitle,
  onRemove
}: {
  pageUrl: string
  bookmarkable: boolean
  bookmarked: string | null
  /** The title being edited, or null when the notice is just a sentence. */
  editTitle: string | null
  onEditTitle: (title: string | null) => void
  onToggle: () => void
  onSaveTitle: () => void
  onRemove: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const activeId = useShell((state) => state.activeId)
  const starNotice = useShell((state) => state.starNotice)

  const on = bookmarked === pageUrl && bookmarkable

  return (
    <>
      <MediaButton tabId={activeId ?? undefined} />
      {/* Save/unsave. Disabled rather than hidden on internal pages: a control that comes and goes
          moves the address field under the cursor, and the address field is the one thing on this
          row that must not move. */}
      <button
        aria-label={on ? t('bookmark.remove') : t('bookmark.save')}
        aria-pressed={on}
        className={`nav-button star${on ? ' on' : ''}`}
        data-disabled-reason={!bookmarkable ? t('chrome.starInternal') : undefined}
        disabled={!bookmarkable}
        onClick={onToggle}
        title={on ? t('bookmark.remove') : t('bookmark.save')}
        type="button"
      >
        <Star aria-hidden="true" fill={on ? 'currentColor' : 'none'} size={16} strokeWidth={2} />
      </button>
      {starNotice !== null && starNotice.url === pageUrl ? (
        <div className="bookmark-bar" role="status">
          {starNotice.kind === 'failed' ? (
            <span className="bookmark-bar-text">{t('bookmark.failed')}</span>
          ) : starNotice.kind === 'remove-failed' ? (
            <span className="bookmark-bar-text">{t('bookmark.removeFailed')}</span>
          ) : editTitle !== null ? (
            <form
              className="bookmark-bar-edit"
              onSubmit={(event) => {
                event.preventDefault()
                onSaveTitle()
              }}
            >
              <input
                aria-label={t('bookmark.edit')}
                autoFocus
                onChange={(event) => onEditTitle(event.target.value)}
                value={editTitle}
              />
              <button type="submit">{t('chrome.save')}</button>
              <button type="button" onClick={() => onEditTitle(null)}>
                {t('chrome.cancel')}
              </button>
            </form>
          ) : (
            <>
              <span className="bookmark-bar-text">{t('bookmark.saved', { title: starNotice.title })}</span>
              <button type="button" onClick={() => onEditTitle(starNotice.title)}>
                {t('bookmark.edit')}
              </button>
              <button onClick={onRemove} type="button">
                {t('bookmark.remove')}
              </button>
            </>
          )}
        </div>
      ) : null}
    </>
  )
}
