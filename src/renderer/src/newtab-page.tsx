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

import { readInjectedData, readInjectedLanguage } from './newtab-data'
import { buildNewtab, type NewtabInput } from './newtab-model'
import { setLanguageSetting, useTranslate } from './use-i18n'

declare global {
  interface Window {
    __NEWTAB__?: unknown
  }
}

export function NewtabPage(): ReactElement {
  const t = useTranslate()
  const [data, setData] = useState<NewtabInput | null>(null)

  useEffect(() => {
    const injected = typeof window === 'undefined' ? undefined : window.__NEWTAB__
    setLanguageSetting(readInjectedLanguage(injected))
    setData(readInjectedData(injected))
  }, [])

  // Nothing rather than an empty frame: before the blob is read there is no decision to draw, and a flash of
  // "no recent tabs yet" that is replaced a frame later reads as a glitch.
  if (data === null) return <div className="newtab" />

  const model = buildNewtab(data)

  return (
    <div className="newtab">
      <div className="newtab-inner">
        {model.blocks.map((block) => (
          <section className="newtab-block" key={block.kind}>
            <h2 className="newtab-heading">{t(block.titleKey)}</h2>
            <ul className="newtab-list">
              {block.items.map((item) => (
                <li key={item.url}>
                  {/* A plain anchor, not a router: this document is a tab, and a link is what makes the
                      browser handle it (history, back, middle-click) the same way as any other page. */}
                  <a className="newtab-row" href={item.url}>
                    <span className="newtab-title">{item.title}</span>
                  </a>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  )
}
