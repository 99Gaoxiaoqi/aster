import assert from 'node:assert/strict'
import test from 'node:test'
import type { BrowserWindow, WebContents } from 'electron'

import type { Rect } from '../src/shared/types'
import type { SelectionRect } from '../src/shared/selection-protocol'
import {
  SelectionSurface,
  type SelectionCardFactory,
  type SelectionCardHandle,
  type SelectionHost,
  type SelectionTab
} from '../src/main/selection-surface'

const area: Rect = { x: 0, y: 0, width: 1000, height: 800 }
const anchor: SelectionRect = { x: 10, y: 20, width: 30, height: 40 }

interface FakeCard extends SelectionCardHandle {
  closed: boolean
  reloads: string[]
  visible: boolean
  relayouts: Rect[]
}

const makeSurface = () => {
  const cards: FakeCard[] = []
  const translations: string[] = []
  let focused = 0
  let activeId: number | null = 7
  let tab: SelectionTab | null = {
    id: 7,
    contents: {
      isDestroyed: () => false,
      getURL: () => 'https://example.test/',
      getZoomFactor: () => 2,
      focus: () => {
        focused += 1
      },
      executeJavaScriptInIsolatedWorld: () => Promise.resolve('ok')
    } as unknown as WebContents,
    bounds: () => ({ x: 100, y: 50, width: 500, height: 400 })
  }
  let contentBounds: Rect | null = area
  let pageHidden = false

  const host: SelectionHost = {
    window: {} as BrowserWindow,
    tab: () => tab,
    activeId: () => activeId,
    contentBounds: () => contentBounds,
    pageHidden: () => pageHidden,
    pageArea: () => area,
    focusActivePage: () => {
      focused += 1
    },
    openTranslation: (text) => translations.push(text)
  }

  const factory: SelectionCardFactory = (cardHost, request) => {
    const card: FakeCard = {
      id: request.id,
      closed: false,
      reloads: [],
      visible: true,
      relayouts: [],
      close: () => {
        if (card.closed) return
        card.closed = true
        cardHost.onClosed()
      },
      reload: (url) => card.reloads.push(url),
      relayout: (rect) => card.relayouts.push(rect),
      setVisible: (visible) => {
        card.visible = visible
      }
    }
    cards.push(card)
    return card
  }

  const surface = new SelectionSurface(host, factory)
  return {
    surface,
    cards,
    translations,
    focused: () => focused,
    setActive: (id: number | null) => {
      activeId = id
    },
    setTab: (next: SelectionTab | null) => {
      tab = next
    },
    setContentBounds: (next: Rect | null) => {
      contentBounds = next
    },
    setPageHidden: (next: boolean) => {
      pageHidden = next
    }
  }
}

test('show refuses a missing, inactive or unstaged tab without making a card', () => {
  const h = makeSurface()
  h.setTab(null)
  assert.equal(h.surface.show(7, 'missing', anchor), false)

  h.setTab({
    id: 7,
    contents: { isDestroyed: () => false } as unknown as WebContents,
    bounds: () => area
  })
  h.setActive(8)
  assert.equal(h.surface.show(7, 'inactive', anchor), false)

  h.setActive(7)
  h.setContentBounds(null)
  assert.equal(h.surface.show(7, 'unstaged', anchor), false)
  assert.equal(h.cards.length, 0)
})

test('a new card closes the card it replaces', () => {
  const h = makeSurface()
  assert.equal(h.surface.show(7, 'first', anchor), true)
  assert.equal(h.surface.show(7, 'second', anchor), true)
  assert.equal(h.cards.length, 2)
  assert.equal(h.cards[0]?.closed, true, 'the replaced card must be closed before the new one is created')
  assert.equal(h.surface.parentTabId(), 7)
})

test('reload and close are scoped by card id', () => {
  const h = makeSurface()
  h.surface.show(7, 'first', anchor)
  h.surface.show(7, 'second', anchor)

  h.surface.reload('first', 'first-url')
  h.surface.reload('second', 'second-url')
  assert.deepEqual(h.cards[0]?.reloads, [])
  assert.deepEqual(h.cards[1]?.reloads, ['second-url'])

  h.surface.close('first')
  assert.equal(h.cards[1]?.closed, false)
  h.surface.close('second')
  assert.equal(h.cards[1]?.closed, true)
  assert.equal(h.surface.hasCard(), false)
})

test('write passes the page verdict through, and install/action use the same host tab', async () => {
  const h = makeSurface()
  const answer = await h.surface.write(7, 'replace', 'new text')
  assert.equal(answer, 'ok')

  h.surface.install(7)
  const result = h.surface.action(7, 'translate', 'hello')
  assert.deepEqual(result, { ok: true })
  assert.deepEqual(h.translations, ['hello'])
})

test('visibility and keyboard return follow the card and the page-hidden flag', () => {
  const h = makeSurface()
  h.surface.show(7, 'visible', anchor)
  h.surface.setVisible(false)
  assert.equal(h.cards[0]?.visible, false)

  h.setPageHidden(true)
  h.surface.close()
  assert.equal(h.focused(), 0)

  h.setPageHidden(false)
  h.surface.show(7, 'again', anchor)
  h.surface.close()
  assert.equal(h.focused(), 1)
})
