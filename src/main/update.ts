/**
 * Checking whether there is a newer version.
 *
 * Deliberately not an auto-updater. `electron-updater` installs code the moment it decides to, which
 * requires a signed feed, a publish target, and a release pipeline this project does not have - and an
 * updater that cannot be verified end to end is a feature that ships as a promise.
 *
 * What this does instead: read a feed, compare versions, and tell the truth about both. The download is
 * the person's decision, and the sentence says so rather than implying something happened in the
 * background.
 *
 * The comparison is the part that has to be right, because "1.10.0 is newer than 1.9.0" is exactly the
 * kind of thing a string compare gets wrong in a way nobody notices until a release is silently ignored.
 */

export interface UpdateFeed {
  readonly version: string
  readonly url: string
  readonly notes: string
}

export type UpdateVerdict =
  | { readonly kind: 'newer'; readonly feed: UpdateFeed }
  | { readonly kind: 'same'; readonly feed: UpdateFeed }
  | { readonly kind: 'older'; readonly feed: UpdateFeed }
  | { readonly kind: 'unknown'; readonly reason: string }

/** `v1.2.3-beta.1+sha` -> `[1, 2, 3]`. Anything unparseable returns null rather than a guess. */
export const parseVersion = (value: string): number[] | null => {
  const cleaned = value.trim().replace(/^v/i, '').split('+')[0] ?? ''
  if (cleaned === '') return null
  const core = cleaned.split('-')[0] ?? ''
  const parts = core.split('.')
  if (parts.length === 0) return null
  const numbers: number[] = []
  for (const part of parts) {
    if (!/^\d+$/.test(part)) return null
    numbers.push(Number(part))
  }
  return numbers
}

/**
 * Negative, zero, or positive, like a comparator.
 *
 * Missing components count as zero, so `1.2` and `1.2.0` are the same version - they are, to every
 * release tool that writes them.
 */
export const compareVersions = (left: string, right: string): number | null => {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (a === null || b === null) return null
  const length = Math.max(a.length, b.length)
  for (let index = 0; index < length; index += 1) {
    const one = a[index] ?? 0
    const other = b[index] ?? 0
    if (one !== other) return one < other ? -1 : 1
  }
  return 0
}

/**
 * The feed, out of whatever shape the endpoint uses.
 *
 * Two shapes are accepted because the two obvious endpoints differ: this project's own releases
 * (`{tag_name, html_url, body}`) and a hand-written file (`{version, url, notes}`). Accepting both means
 * somebody pointing this at their own json does not have to rename their keys.
 */
export const parseFeed = (payload: unknown): { feed?: UpdateFeed; reason?: string } => {
  if (payload === null || typeof payload !== 'object') return { reason: '更新源返回的不是对象' }
  const body = payload as Record<string, unknown>

  const version = typeof body.version === 'string' ? body.version : typeof body.tag_name === 'string' ? body.tag_name : ''
  const url = typeof body.url === 'string' ? body.url : typeof body.html_url === 'string' ? body.html_url : ''
  const notes = typeof body.notes === 'string' ? body.notes : typeof body.body === 'string' ? body.body : ''

  if (version.trim() === '') return { reason: '更新源里没有版本号（version 或 tag_name）' }
  if (parseVersion(version) === null) return { reason: `看不懂的版本号：${version}` }
  return {
    feed: {
      version: version.trim(),
      // A feed without a link is still useful: it says a release exists, and the settings page can say
      // "有新版本，但没有给下载地址" instead of pretending there is nothing.
      url: url.trim(),
      notes: notes.replace(/\s+/g, ' ').trim().slice(0, 400)
    }
  }
}

export const verdictFor = (current: string, payload: unknown): UpdateVerdict => {
  const parsed = parseFeed(payload)
  if (parsed.feed === undefined) return { kind: 'unknown', reason: parsed.reason ?? '更新源不可读' }
  const comparison = compareVersions(parsed.feed.version, current)
  if (comparison === null) return { kind: 'unknown', reason: `当前版本号看不懂：${current}` }
  if (comparison > 0) return { kind: 'newer', feed: parsed.feed }
  if (comparison === 0) return { kind: 'same', feed: parsed.feed }
  return { kind: 'older', feed: parsed.feed }
}

/** The sentence the settings page shows. Built here so the wording is testable, not assembled in jsx. */
export const describeVerdict = (current: string, verdict: UpdateVerdict): string => {
  switch (verdict.kind) {
    case 'newer':
      return `有新版本：${verdict.feed.version}（你现在是 ${current}）。${
        verdict.feed.url === '' ? '更新源没有给下载地址。' : '下载地址在上面的链接里，装的时候仍然要手动运行安装包。'
      }`
    case 'same':
      return `已经是最新的（${current}）。`
    case 'older':
      return `更新源上的版本（${verdict.feed.version}）比你装的（${current}）旧，可能是这个地址指错了。`
    case 'unknown':
      return `没查成：${verdict.reason}`
  }
}
