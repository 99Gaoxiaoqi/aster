/**
 * The page a failed navigation lands on.
 *
 * `did-fail-load` gives a code and an English description; neither is what a person needs. The code is
 * stable and documented (Chromium's `net_error_list`), so it is the input to a small classification,
 * and the classification is the input to a sentence. That split is the whole module: `classifyLoadError`
 * is testable arithmetic on numbers, and `renderErrorPage` is a string with an escalated url in it.
 *
 * Two rules that shaped the text:
 *
 *   The address is echoed, because the common failure is a typo in the address bar and the user cannot
 *   fix what they cannot see. It goes into the page escaped and into the retry link raw - two readers,
 *   two encodings, the same split the bookmarks page documents.
 *
 *   The certificate case does not offer "continue anyway". A page that looks like the browser but is
 *   not the site is the one case where a button is the attack, so the page says what is wrong and stops.
 *
 * No script: the page renders user-influenced text (the url), and a page with no script has nothing to
 * inject into.
 */
export type ErrorKind = 'dns' | 'offline' | 'refused' | 'timeout' | 'certificate' | 'blocked' | 'other'

export type Escape = (value: string) => string

/**
 * Chromium net error codes, grouped.
 *
 * The boundaries matter more than the individual numbers: certificate errors occupy -200..-299 and the
 * TLS handshake failures sit beside them, so a code this build has never seen in that range still gets
 * the certificate warning rather than a generic sentence. Everything unrecognised falls to `other`,
 * which is an honest answer.
 */
export const classifyLoadError = (code: number): ErrorKind => {
  if (code === -105 || code === -137 || code === -119 || code === -400) return 'dns'
  if (code === -106 || code === -21 || code === -15) return 'offline'
  if (code === -102 || code === -100 || code === -101 || code === -103 || code === -104 || code === -109) {
    return 'refused'
  }
  if (code === -7 || code === -118) return 'timeout'
  if ((code <= -200 && code >= -299) || code === -107 || code === -113 || code === -117 || code === -379 || code === -501) {
    return 'certificate'
  }
  if (code === -20 || code === -27 || code === -30 || code === -312 || code === -302) return 'blocked'
  return 'other'
}

interface ErrorCopy {
  title: string
  /** `{host}` is replaced after escaping, so a hostname can never introduce markup. */
  body: string
}

export const errorCopy = (kind: ErrorKind): ErrorCopy => {
  if (kind === 'dns') {
    return {
      title: '找不到这个网站',
      body: '无法解析 {host} 的地址。检查网址是否拼写正确，或换一个网络再试。'
    }
  }
  if (kind === 'offline') {
    return {
      title: '网络没有连接',
      body: '这台设备当前没有网络。连接 Wi-Fi 或有线网络后重试。'
    }
  }
  if (kind === 'refused') {
    return {
      title: '连接被拒绝',
      body: '网站拒绝了连接。它可能已经关闭，或不允许来自这里的访问。'
    }
  }
  if (kind === 'timeout') {
    return {
      title: '连接超时',
      body: '服务器在时限内没有回应。稍等片刻再试。'
    }
  }
  if (kind === 'certificate') {
    return {
      title: '连接不安全',
      body: '这个网站的安全证书有问题，因此没有继续加载。不要在这里输入密码或支付信息。'
    }
  }
  if (kind === 'blocked') {
    return {
      title: '页面被拦截',
      body: '请求在到达网站之前被拦住了，可能来自网络策略、端口限制或扩展。'
    }
  }
  return {
    title: '无法打开这个页面',
    body: '浏览器在加载时遇到了错误。可以重试，或回到地址栏检查网址。'
  }
}

/** The hostname for the copy, or the whole url when it has no parseable host (a malformed address). */
const hostOf = (url: string): string => {
  try {
    const parsed = new URL(url)
    return parsed.hostname === '' ? url : parsed.hostname
  } catch {
    return url
  }
}

/**
 * The word above the title. It used to be the classification itself ("dns", "offline"), which is an
 * internal name: it tells the reader nothing they can act on, and it looks like a debugging build.
 */
export const errorKindLabel = (kind: ErrorKind): string => {
  if (kind === 'dns') return '域名解析失败'
  if (kind === 'offline') return '网络未连接'
  if (kind === 'refused') return '连接被拒绝'
  if (kind === 'timeout') return '连接超时'
  if (kind === 'certificate') return '证书有问题'
  if (kind === 'blocked') return '请求被拦截'
  return '加载失败'
}

export interface ErrorPageOptions {
  /** The address that failed, as the user typed it or as the tab resolved it. */
  url: string
  code: number
  /** Chromium's own description, shown small: useful when searching, harmless when ignored. */
  description: string
  escape: Escape
  /** The shared `:root` block, injected like every other generated page. */
  style: string
}

export const renderErrorPage = ({ url, code, description, escape, style }: ErrorPageOptions): string => {
  const kind = classifyLoadError(code)
  const copy = errorCopy(kind)
  const body = copy.body.replaceAll('{host}', escape(hostOf(url)))
  // Only an http(s) address is retryable. A retry link to a malformed or internal address is a button
  // that fails the same way twice.
  const retryable = /^https?:\/\//i.test(url)

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${escape(copy.title)}</title>
<style>${style}</style>
</head>
<body>
  <main>
    <p class="kind">${escape(errorKindLabel(kind))}</p>
    <h1>${escape(copy.title)}</h1>
    <p class="reason">${body}</p>
    <p class="target"><span>地址</span><code>${escape(url)}</code></p>
    <p class="actions">
      ${retryable ? `<a class="retry" href="${escape(url)}">重试</a>` : ''}
      <a class="home" href="aster://newtab">打开新标签页</a>
    </p>
    <p class="code">错误代码 ${escape(String(code))}${description === '' ? '' : ' · ' + escape(description)}</p>
  </main>
</body>
</html>`
}

/**
 * Page rules, variables only.
 *
 * A hex literal here would be another copy of the palette outside the two blocks `inline-theme-parity`
 * reads. The test below keeps it that way.
 */
export const ERROR_CSS = `
  main { width: min(640px, calc(100vw - 64px)); margin: 0 auto; padding: 88px 0; }
  .kind { margin: 0 0 10px; color: var(--ink-faint); font-size: 12px; font-weight: 700;
          letter-spacing: .16em; text-transform: uppercase; }
  h1 { margin: 0 0 14px; font-size: 28px; line-height: 1.2; font-weight: 650; }
  .reason { margin: 0 0 22px; color: var(--ink-muted); font-size: 14px; line-height: 1.6; }
  .target { display: flex; align-items: baseline; gap: 10px; margin: 0 0 26px; padding: 10px 12px;
            border: 1px solid var(--border); border-radius: 8px; background: var(--surface); }
  .target span { flex: 0 0 auto; color: var(--ink-faint); font-size: 12px; }
  .target code { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
                 color: var(--ink); font-size: 13px; }
  .actions { display: flex; align-items: center; gap: 10px; margin: 0 0 30px; }
  .actions a { display: inline-flex; align-items: center; height: 36px; padding: 0 16px; border-radius: 8px;
               border: 1px solid var(--border); color: var(--ink); font-size: 13px; text-decoration: none; }
  .actions .retry { border-color: var(--danger); color: var(--danger-text); background: var(--danger-surface); }
  .code { margin: 0; color: var(--ink-faint); font-size: 12px; }
`
