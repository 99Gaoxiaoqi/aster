/**
 * The downloads page, as a string function.
 *
 * `aster://downloads` is a **real page** in its own tab, like `aster://history` and
 * `aster://bookmarks`. That is not a stylistic choice: a DOM overlay drawn over the page's rectangle
 * is painted *under* the `WebContentsView` and cannot be seen at all.
 *
 * The page renders on the main side and re-requests itself on every navigation, so a finished
 * download appears when the page is reloaded and nothing runs in a page that also renders
 * user-supplied text (a filename is user-supplied: it comes from the server).
 *
 * Two things are injected rather than imported:
 *
 *   `escape` - `index.ts` already has the only html escaper in the app, and a second copy would be
 *              the third "same fact, two implementations" of the day.
 *   `style`  - the shared `:root` block. Passing it in keeps this page inside `inline-theme-parity`:
 *              there are two `<style>` blocks in the app, and a third copy of the palette is exactly
 *              what that check exists to prevent.
 */
import { formatBytes, formatWhen, percentOf, type DownloadRecord } from './download-store'
import { qualityChoices, type MediaTabItem } from '../shared/media'
import { fill, pageCopy, type PageCopy, type PageLanguage } from '../shared/page-copy'

export type Escape = (value: string) => string

export interface DownloadsPageOptions {
  downloads: readonly DownloadRecord[]
  /** What the tabs have loaded, offered with their qualities. */
  media?: readonly MediaTabItem[]
  /** Whatever the page should say about the last action, already plain text. */
  notice: string
  escape: Escape
  /** The shared `:root { ... }` block plus any page-agnostic rules, injected by the caller. */
  style: string
  lang?: PageLanguage
}

/**
 * The label for one row's state.
 *
 * Written as a total switch on purpose: a state added to `DownloadState` and forgotten here is a
 * compile error, not a row that silently borrows the label above it. Every previous version of this
 * function ended in a fallback, and a fallback is where the wrong sentence hides.
 */
const stateLabel = (state: DownloadRecord['state'], copy: PageCopy['downloads']): string => {
  switch (state) {
    case 'done':
      return copy.done
    case 'failed':
      return copy.failed
    case 'interrupted':
      return copy.interrupted
    case 'cancelled':
      return copy.cancelled
    case 'running':
      return copy.running
  }
  const unhandled: never = state
  throw new Error(`a download row state has no label: ${String(unhandled)}`)
}

/**
 * A link that forgets one row.
 *
 * The id goes through `encodeURIComponent` and then through the html escaper - two encodings for two
 * readers, and skipping either one is how an id with `&` silently removes the wrong row.
 */
const forgetHref = (id: string, escape: Escape): string => '?action=forget&id=' + escape(encodeURIComponent(id))

const size = (download: DownloadRecord): string => {
  if (download.state === 'running') {
    const percent = percentOf(download)
    const received = formatBytes(download.receivedBytes)
    return percent === null ? received : received + ' · ' + percent + '%'
  }
  return download.totalBytes > 0 ? formatBytes(download.totalBytes) : formatBytes(download.receivedBytes)
}

const qualityLabel = (quality: string, copy: PageCopy['downloads']): string =>
  quality === 'best' ? copy.mediaBest : quality === 'audio' ? copy.mediaAudio : `${quality}p`

const mediaRow = (found: MediaTabItem, escape: Escape, copy: PageCopy['downloads']): string => {
  const { item } = found
  const quality = qualityChoices(item)
    .map(
      (choice) =>
        `<a class="quiet" href="?action=media&tab=${found.tabId}&item=${escape(encodeURIComponent(item.id))}&quality=${escape(choice)}">${escape(qualityLabel(choice, copy))}</a>`
    )
    .join('')
  return `
      <li class="media-found">
        <div class="media-found-line">
          <span class="name" title="${escape(item.title)}">${escape(item.title)}</span>
          <span class="size">${escape(item.kind === 'file' ? copy.mediaVideo : copy.mediaStream)}${item.size === undefined ? '' : ' · ' + escape(formatBytes(item.size))}</span>
        </div>
        <div class="media-found-line">
          <span class="when">${escape(found.tabTitle)}</span>
          <span class="actions">${
            item.drm === undefined
              ? quality
              : `<span class="state">${escape(copy.mediaDrm)}</span>`
          }</span>
        </div>
      </li>`
}

const row = (download: DownloadRecord, escape: Escape, copy: PageCopy['downloads']): string => `
      <li class="row" data-state="${escape(download.state)}">
        <span class="name" title="${escape(download.filename)}">${escape(download.filename)}</span>
        <span class="size">${escape(size(download))}</span>
        <span class="state">${escape(stateLabel(download.state, copy))}</span>
        <span class="when">${escape(formatWhen(download.startedAt))}</span>
        <span class="actions">
        ${
          download.state === 'done' && download.path !== ''
            ? `<a class="quiet" href="?action=open&id=${escape(encodeURIComponent(download.id))}">${escape(copy.openFile)}</a>
        <a class="quiet" href="?action=reveal&id=${escape(encodeURIComponent(download.id))}">${escape(copy.reveal)}</a>`
            : ''
        }
        ${
          download.state === 'running'
            ? `<a class="quiet" href="?action=cancel&id=${escape(encodeURIComponent(download.id))}">${escape(copy.cancel)}</a>`
            : ''
        }
        <a class="remove" href="${forgetHref(download.id, escape)}" aria-label="${escape(copy.removeLabel)}">${escape(copy.remove)}</a>
        </span>
      </li>`

export const renderDownloadsPage = ({
  downloads,
  media = [],
  notice,
  escape,
  style,
  lang = 'zh-CN'
}: DownloadsPageOptions): string => {
  const { htmlLang, downloads: copy } = pageCopy(lang)
  const rows = downloads.map((download) => row(download, escape, copy)).join('')
  const found = media.map((item) => mediaRow(item, escape, copy)).join('')

  return `<!doctype html>
<html lang="${htmlLang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(copy.title)}</title>
<style>${style}</style>
</head>
<body>
  <main>
    <header>
      <h1>${escape(copy.title)}</h1>
      <p class="summary">${escape(fill(copy.count, { count: downloads.length }))}${notice === '' ? '' : ' · ' + escape(notice)}</p>
      ${downloads.length === 0 ? '' : `<a class="danger" href="?action=clear">${escape(copy.clear)}</a>`}
    </header>
    ${
      media.length === 0
        ? ''
        : `<section class="found"><h2>${escape(copy.mediaHeading)}</h2><ul class="items">${found}</ul></section>`
    }
    ${
      downloads.length === 0
        ? `<p class="empty">${escape(copy.empty)}</p>`
        : `<ul class="items">${rows}
    </ul>`
    }
  </main>
</body>
</html>`
}

/**
 * Page rules, using **only** variables the caller defined.
 *
 * No hex literal appears here on purpose: `inline-theme-parity` checks every `<style>` block against
 * `styles.css`, and a third copy of the palette is the cheapest way to break it.
 */
export const DOWNLOADS_CSS = `
  .summary { margin: 0 0 18px; color: var(--ink-muted); font-size: calc(13px * var(--font-scale)); }
  .items { display: flex; flex-direction: column; gap: 6px; padding: 0; margin: 0; list-style: none; }
  .row {
    display: grid; grid-template-columns: minmax(0, 1fr) auto auto auto auto; align-items: center; gap: 12px;
    padding: 8px 12px; border: 1px solid var(--separator); border-radius: 8px; background: var(--surface);
    transition: background-color var(--motion-hover) var(--motion-ease);
  }
  .row:hover { background: var(--surface-secondary); }
  .name { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: calc(13px * var(--font-scale)); font-weight: 600; }
  .size, .state, .when { color: var(--ink-faint); font-size: calc(12px * var(--font-scale)); white-space: nowrap; }
  .actions { display: inline-flex; align-items: center; justify-content: flex-end; gap: 6px; flex-wrap: wrap; }
  .row[data-state='failed'] .state { color: var(--danger-text); }
  .remove { color: var(--ink-muted); font-size: calc(12px * var(--font-scale)); text-decoration: none; padding: 4px 8px; border-radius: 6px;
            transition: color var(--motion-hover) var(--motion-ease), background-color var(--motion-hover) var(--motion-ease); }
  .remove:hover { color: var(--danger-text); background: var(--danger-surface); }
  .quiet { color: var(--ink-muted); font-size: calc(12px * var(--font-scale)); text-decoration: none; padding: 4px 8px; border-radius: 6px; border: 1px solid var(--border);
           transition: color var(--motion-hover) var(--motion-ease), border-color var(--motion-hover) var(--motion-ease); }
  .quiet:hover { color: var(--ink); }
  .danger { display: inline-flex; align-items: center; height: 36px; padding: 0 12px; border-radius: 6px; font-size: calc(12px * var(--font-scale)); text-decoration: none; border: 1px solid var(--danger); color: var(--danger-text); background: var(--danger-surface);
            transition: border-color var(--motion-hover) var(--motion-ease); }
  .danger:hover { border-color: var(--danger-text); }
  .found { margin: 0 0 24px; }
  .found h2 { margin: 0 0 8px; color: var(--ink-muted); font-size: calc(12px * var(--font-scale)); font-weight: 700; letter-spacing: .04em; text-transform: uppercase; }
  .media-found { display: flex; flex-direction: column; gap: 8px; padding: 8px 12px; border: 1px solid var(--separator); border-radius: 8px; background: var(--surface); }
  .media-found-line { display: flex; align-items: center; justify-content: space-between; gap: 12px; min-width: 0; }
  .empty { margin-top: 30px; padding: 24px; text-align: center; border: 1px dashed var(--border); border-radius: 12px; color: var(--ink-faint); font-size: calc(16px * var(--font-scale)); }
  @media (max-width: 620px) { .row { grid-template-columns: 1fr; } }
`
