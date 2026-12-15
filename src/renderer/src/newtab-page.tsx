/**
 * The new-tab page.
 *
 * It runs in a tab, which is the fact that shapes this file. A tab is a `WebContentsView` created with
 * `sandbox: true, contextIsolation: true, nodeIntegration: false` and **no preload** (`browser-manager.ts:189`),
 * and that is deliberate: "only our own UI is trusted" rests on pages not having the bridge. So this page
 * cannot ask the main process anything.
 *
 * The data therefore arrives **injected**: the protocol handler serves the built page with one JSON script
 * containing the closed-tab stack, the frequent sites and the language. That is not a workaround - a preload
 * attached to the view would stay attached after the tab navigated to a website, which is the one thing this
 * architecture exists to prevent.
 *
 * Everything the page shows comes through `buildNewtab`, so the rule "no empty block" is enforced in one place
 * and tested without React.
 */
import { useEffect, useState } from 'react'
import type { ReactElement } from 'react'

import { nextIndex } from './list-nav'
import { readInjectedData, readInjectedLanguage } from './newtab-data'
import { buildNewtab, type NewtabInput } from './newtab-model'
import { setLanguageSetting, useTranslate } from './use-i18n'

declare global {
  interface Window {
    __NEWTAB__?: unknown
  }
}

/**
 * The opening beat: two stroked rings that expand once and fade, then leave the page still.
 *
 * Decorative and `aria-hidden`, so it is never something to read out or tab through. It is drawn by CSS alone -
 * no timing state, no timers - because this document has no preload and no bridge, and a flourish is not worth
 * the first thing that would have to be injected to drive it.
 */
function NewtabIntro(): ReactElement {
  return (
    <div className="newtab-intro" aria-hidden="true">
      <span className="newtab-intro-ring" />
      <span className="newtab-intro-ring" />
    </div>
  )
}

export function NewtabPage(): ReactElement {
  const t = useTranslate()
  const [data, setData] = useState<NewtabInput | null>(null)
  const [active, setActive] = useState(-1)

  useEffect(() => {
    const injected = typeof window === 'undefined' ? undefined : window.__NEWTAB__
    setLanguageSetting(readInjectedLanguage(injected))
    setData(readInjectedData(injected))
  }, [])

  // Decoration rather than a data conclusion: before the blob is read there is nothing to say about tabs, and
  // a flash of "no recent tabs yet" replaced a frame later reads as a glitch. The opening rings are the one
  // thing that may be drawn in this frame - they claim nothing, and they are gone before the rows appear.
  const model = data === null ? null : buildNewtab(data)
  const rows = model === null ? [] : model.blocks.flatMap((block) => block.items)

  /**
   * Arrow keys move a highlight through every row on the page, in reading order; Enter follows it.
   *
   * One list rather than one per block: the page is read top to bottom, and a highlight that stops at a block
   * boundary is the behaviour of a widget, not of a page. The rule itself lives in `list-nav` because the
   * address bar uses the same one.
   */
  useEffect(() => {
    if (rows.length === 0) return undefined
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'ArrowDown') {
        event.preventDefault()
        setActive((current) => nextIndex(current, rows.length, 1))
        return
      }
      if (event.key === 'ArrowUp') {
        event.preventDefault()
        setActive((current) => nextIndex(current, rows.length, -1))
        return
      }
      if (event.key === 'Enter' && active >= 0) {
        const target = rows[active]
        if (target !== undefined) {
          event.preventDefault()
          window.location.href = target.url
        }
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [rows, active])

  if (model === null)
    return (
      <div className="newtab">
        <NewtabIntro />
      </div>
    )

  return (
    <div className="newtab">
      <NewtabIntro />
      <div className="newtab-inner">
        {model.blocks.map((block) => (
          <section className="newtab-block" key={block.kind}>
            <h2 className="newtab-heading">{t(block.titleKey)}</h2>
            <ul className="newtab-list">
              {block.items.map((item) => {
                const index = rows.indexOf(item)
                return (
                  <li key={item.url}>
                    {/* A plain anchor, not a router: this document is a tab, and a link is what makes the
                        browser handle it (history, back, middle-click) the same way as any other page. */}
                    <a className="newtab-row" data-active={index === active} href={item.url}>
                      <span className="newtab-title">{item.titleKey === undefined ? item.title : t(item.titleKey)}</span>
                    </a>
                  </li>
                )
              })}
            </ul>
          </section>
        ))}
      </div>
    </div>
  )
}
