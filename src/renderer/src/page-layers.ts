/**
 * Every box the renderer can draw over the page, and what keeps it from being invisible.
 *
 * The page is a native `WebContentsView` above this document (or, for a shell page, a `<div>` in it),
 * so a DOM box in the page's rectangle is painted underneath and simply not there. Three dispositions
 * are the only honest answers:
 *
 * - `hide` - the page view goes away while the box is open. Right for a surface that owns the screen
 *   anyway (the palette, a dialog, the address bar's dropdown: while you are typing in the address bar
 *   you are not reading the page).
 * - `clamp` - the box is placed with the page rectangle as a keep-out, so it stays in a strip the page
 *   never occupies. Right for surfaces that must not interrupt reading: the right-click menu in the
 *   sidebar, the disabled-reason tip, the tab hover preview.
 * - `outside` - it is drawn in a row or column the page does not own, by construction (the sidebar's
 *   toast slot, the composer's model menu, the topbar's media panel).
 * - `inside` - it is positioned inside a container that clips it, and that container never crosses the
 *   page; a badge or a decoration. Listed so the gate's scan has no exemptions to grow, each with the
 *   reason it cannot leave its column.
 *
 * `tests/page-layers.test.ts` reads this table and the stylesheet together: a new floating box that is
 * not listed here fails the suite with its class name, the way an unjudged height rule fails
 * `row-units`. Naming a disposition is not enough - each row also names the file and the expression
 * that carries it out, and the gate checks that the mechanism is really there.
 */
export type LayerDisposition = 'hide' | 'clamp' | 'outside' | 'inside'

export interface PageLayer {
  /** The class the box carries, as the stylesheet writes it. */
  selector: string
  disposition: LayerDisposition
  /** The file that carries the disposition out. */
  where: string
  /** The expression in that file the gate looks for. */
  mechanism: string
  /** One sentence a reader can disagree with. */
  why: string
  /**
   * Set while the mechanism is not written yet: what is missing and which change removes this line.
   * The gate prints every pending row, so a disposition cannot become a place where bugs are parked.
   */
  pending?: string
}

export const PAGE_LAYERS: readonly PageLayer[] = [
  {
    selector: '.address-suggest',
    disposition: 'hide',
    where: 'src/renderer/src/chrome.tsx',
    mechanism: 'useCoversPage(suggestOpen)',
    why: '联想列表从地址栏往下长，正好落在页面矩形里；列表开着的时候人在打字，不在读页面'
  },
  {
    selector: '.address-offer-card',
    disposition: 'hide',
    where: 'src/renderer/src/chrome.tsx',
    mechanism: 'useCoversPage(offerOpen)',
    why: '同一个位置、同一个理由：开卡片是为了读它，不是为了同时读页面'
  },
  {
    selector: '.overlay',
    disposition: 'hide',
    where: 'src/renderer/src/store.ts',
    mechanism: 'settingsOpen',
    why: '对话框本身就是那个时刻的全部内容，页面在它后面本来也不该可读'
  },
  {
    selector: '.auth-backdrop',
    disposition: 'hide',
    where: 'src/renderer/src/auth-prompt.tsx',
    mechanism: 'useCoversPage(prompt !== null)',
    why: '代理或站点认证提示接管当前窗口时页面必须让位；Little Window 同样把原生页面隐藏到提示关闭'
  },
  {
    selector: '.palette-scrim',
    disposition: 'hide',
    where: 'src/renderer/src/store.ts',
    mechanism: 'paletteOpen',
    why: '命令面板与对话框同一条：打开时页面让位，这正是 0.6.3 修的那个 bug'
  },
  {
    selector: '.context-menu',
    disposition: 'clamp',
    where: 'src/renderer/src/context-menu.tsx',
    mechanism: 'const keepOut = pageRect()',
    why: '标签和工具栏的右键菜单锚在侧栏列里，208 宽装得下，只要不越过页面矩形'
  },
  {
    selector: '.reason-tip',
    disposition: 'clamp',
    where: 'src/renderer/src/disabled-reason.tsx',
    mechanism: 'const tipKeepOut = pageRect()',
    why: '置灰控件的说明是两秒后的补充信息，不能为了它把页面藏起来'
  },
  {
    selector: '.peek',
    disposition: 'clamp',
    where: 'src/renderer/src/peek.tsx',
    mechanism: 'clampPeekTop(shown.rect.top',
    why:
      '悬停预览是顺手看的东西，藏页面会让鼠标扫过标签栏时整块内容闪；' +
      '横向天然不越界，因为卡片宽度锁在 calc(var(--sidebar-width) - 12px)，真正要夹的是纵向'
  },
  {
    selector: '.space-list',
    disposition: 'outside',
    where: 'src/renderer/src/spaces-bar.tsx',
    mechanism: 'space-list',
    why: '空间切换器的下拉挂在侧栏宽度的列里，页面矩形从 256px 才开始'
  },
  {
    selector: '.toolbar-menu',
    disposition: 'outside',
    where: 'src/renderer/src/sidebar-toolbar.tsx',
    mechanism: 'toolbar-menu',
    why: '工具栏的可钉选动作列表就长在工具栏下方，整列都在页面左边'
  },
  {
    selector: '.engine-menu',
    disposition: 'outside',
    where: 'src/renderer/src/agent-panel.tsx',
    mechanism: 'engine-menu',
    why: '模型选择器在 composer 的胶囊上方，那一列是 Agent 面板，不压页面'
  },
  {
    selector: '.media-panel',
    disposition: 'outside',
    where: 'src/renderer/src/media-button.tsx',
    mechanism: 'media-panel',
    why: '媒体面板挂在顶栏高度之内、右端对齐，页面从顶栏下沿才开始'
  },
  {
    selector: '.bookmark-bar',
    disposition: 'outside',
    where: 'src/renderer/src/chrome.tsx',
    mechanism: 'bookmark-bar',
    why: '收藏确认条与地址栏同一行族，收起时不留空行；#7 把它并进顶栏行，不压页面'
  },
  {
    selector: '.toast',
    disposition: 'outside',
    where: 'src/renderer/src/toast.tsx',
    mechanism: 'toast',
    why: 'toast 钉在侧栏宽度的左下角，和页面矩形不重叠（这也是它能一直可见的原因）'
  },
  {
    selector: '.quit-warning',
    disposition: 'outside',
    where: 'src/renderer/src/quit-warning.tsx',
    mechanism: 'quit-warning',
    why: '"按住 Ctrl+Q"提示在侧栏列、toast 槽上方，是刻意留在页面之外的'
  }
]
