/**
 * The topbar's page-scoped data, kept outside the view.
 *
 * These hooks own fetching, the main-process broadcasts and the request sequence numbers. The decisions
 * they apply are pure functions in `chrome-data.ts`; the component below only draws the returned values.
 */
import { useEffect, useRef, useState } from 'react'
import { buildRows, type HistoryLike, type SuggestionRow } from './address-suggest'
import {
  bookmarkRecordFrom,
  decideBookmarkTitleWrite,
  decideBookmarkToggle,
  isStaleSeq,
  shouldRefetchSuggestions,
  type BookmarkRecord
} from './chrome-data'
import type { PanelTrust } from './site-panel-model'
import { useShell } from './store'
import { undoOrReport } from './undo'
import { useTranslate } from './use-i18n'

/**
 * The bookmark state for one page.
 *
 * The record keeps the url with the title, time and list position: a check that started on page A cannot
 * fill the star on page B, and clearing it cannot forget one of the four fields.
 */
export function useBookmark(pageUrl: string, bookmarkable: boolean) {
  const [record, setRecord] = useState<BookmarkRecord | null>(null)
  const [editTitle, setEditTitle] = useState<string | null>(null)
  const pageTitle = useShell(
    (state) => state.tabs.find((tab) => tab.id === state.activeId)?.title || pageUrl
  )
  const starNotice = useShell((state) => state.starNotice)
  const showStarNotice = useShell((state) => state.showStarNotice)
  const dismissStarNotice = useShell((state) => state.dismissStarNotice)
  const showToast = useShell((state) => state.showToast)
  const t = useTranslate()

  useEffect(() => {
    let live = true
    if (!bookmarkable) {
      setRecord(null)
      return () => {
        live = false
      }
    }
    void window.aster.bookmarks
      .list()
      .then((rows) => {
        if (live) setRecord(bookmarkRecordFrom(rows, pageUrl))
      })
      .catch(() => {
        // No answer is not "not saved": an empty star is the honest default.
        if (live) setRecord(null)
      })
    return () => {
      live = false
    }
  }, [pageUrl, bookmarkable])

  // Ctrl+D and the toast's undo change the library without going through this component.
  useEffect(() => {
    return window.aster.onEvent((event) => {
      if (event.type !== 'ux') return
      if (event.notice.kind === 'bookmark-added' && event.notice.url === pageUrl) {
        setRecord({
          url: pageUrl,
          title: event.notice.title,
          addedAt: event.notice.addedAt,
          index: 0
        })
      } else if (event.notice.kind === 'bookmark-removed' && event.notice.url === pageUrl) {
        setRecord(null)
      }
    })
  }, [pageUrl])

  const remove = (): void => {
    const title = record?.title || pageTitle
    const addedAt = record?.addedAt || Date.now()
    const index = record?.index ?? 0
    const removeSaved = window.aster.bookmarks.remove
    void removeSaved(pageUrl)
      .then((removed) => {
        if (!removed) {
          showStarNotice('remove-failed', pageUrl, title)
          return
        }
        setRecord(null)
        setEditTitle(null)
        if (starNotice !== null) dismissStarNotice(starNotice.id)
        const undo = (): Promise<void> =>
          undoOrReport(
            async () => {
              const restoreSaved = window.aster.bookmarks.restore
              const restored = await restoreSaved({ url: pageUrl, title, addedAt }, index)
              return restored !== null
            },
            () => showToast(t('toast.undoFailed'), { label: t('toast.retry'), run: undo })
          )
        showToast(t('toast.bookmarkRemoved', { title }), {
          label: t('toast.undo'),
          run: undo
        })
      })
      .catch(() => showStarNotice('remove-failed', pageUrl, title))
  }

  const toggle = (): void => {
    if (!bookmarkable) return
    if (decideBookmarkToggle(record, pageUrl) === 'remove') {
      remove()
      return
    }
    void window.aster.bookmarks
      .add(pageUrl, pageTitle)
      .then((saved) => {
        if (saved === null) {
          setRecord(null)
          showStarNotice('failed', pageUrl, pageTitle)
          return
        }
        setRecord({ url: saved.url, title: saved.title, addedAt: saved.addedAt, index: 0 })
        // Main also broadcasts this for Ctrl+D. Showing it here covers a preload that predates the
        // broadcast and makes the response immediate; a second notice only restarts the same bar.
        showStarNotice('saved', saved.url, saved.title)
      })
      .catch(() => {
        setRecord(null)
        showStarNotice('failed', pageUrl, pageTitle)
      })
  }

  const saveTitle = (): void => {
    const title = editTitle ?? ''
    const clean = title.trim()
    setEditTitle(null)
    if (decideBookmarkTitleWrite(record, pageUrl, title) === 'skip') return
    void window.aster.bookmarks
      .add(pageUrl, clean)
      .then((saved) => {
        if (saved === null) {
          showStarNotice('failed', pageUrl, clean)
          return
        }
        setRecord({ url: saved.url, title: saved.title, addedAt: saved.addedAt, index: 0 })
        showStarNotice('saved', saved.url, saved.title)
      })
      .catch(() => showStarNotice('failed', pageUrl, clean))
  }

  return {
    record,
    editTitle,
    setEditTitle,
    toggle,
    saveTitle,
    remove
  }
}

/** The site-trust verdict for the tab under the panel, refreshed when it opens or changes. */
export function useSiteTrust(activeId: number | null | undefined, open: boolean) {
  const [trust, setTrust] = useState<PanelTrust | null>(null)
  const seq = useRef(0)

  useEffect(() => {
    if (!open || activeId === null || activeId === undefined) return
    const current = ++seq.current
    void window.aster.site
      .trust(activeId)
      .then((answer) => {
        if (!isStaleSeq(current, seq.current)) setTrust(answer)
      })
      .catch(() => {
        if (!isStaleSeq(current, seq.current)) setTrust(null)
      })
  }, [open, activeId])

  return { trust, reset: () => setTrust(null) }
}

/** Address suggestions whose older answers cannot overwrite a newer list. */
export function useAddressSuggestions(address: string) {
  const [rows, setRows] = useState<SuggestionRow[]>([])
  const [index, setIndex] = useState(-1)
  const seq = useRef(0)
  const previousAddress = useRef<string | null>(null)

  useEffect(() => {
    const previous = previousAddress.current
    previousAddress.current = address
    const current = ++seq.current
    if (!shouldRefetchSuggestions(previous, address)) {
      setRows([])
      setIndex(-1)
      return
    }
    const query = address.trim()
    let historyRows: HistoryLike[] = []
    let engineRows: string[] = []
    let closed = false
    const apply = () => {
      if (closed || isStaleSeq(current, seq.current)) return
      setRows(buildRows(historyRows, engineRows))
      setIndex(-1)
    }
    // A short delay: typing three characters must not fire three requests.
    const timer = setTimeout(() => {
      void window.aster.history
        .suggest({ query, limit: 8 })
        .then((visits) => {
          historyRows = visits.map((visit) => ({ url: visit.url, title: visit.title }))
          apply()
        })
        .catch(() => {
          // No history is a normal state on a fresh profile.
          apply()
        })
      const engine = window.aster.suggest
      if (engine !== undefined) {
        void engine
          .query(query)
          .then((phrases) => {
            engineRows = phrases
            apply()
          })
          .catch(() => undefined)
      }
    }, 80)
    return () => {
      closed = true
      clearTimeout(timer)
    }
  }, [address])

  return {
    rows,
    index,
    setIndex,
    close: () => {
      setRows([])
      setIndex(-1)
    }
  }
}
