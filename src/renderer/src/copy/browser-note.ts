/**
 * The sentence under a browser note row (#239).
 *
 * The transcript stores only the decision facts; the window's current language picks the words, so
 * changing the language redraws history instead of freezing the language it was written in.
 */
import type { BrowserNote } from '../../../shared/browser-note'
import type { Language } from '../i18n'

const trim = (value: string | undefined): string => (value ?? '').trim()

export function browserNoteText(language: Language, note: BrowserNote): string {
  if (note.kind === 'dialog') {
    const type = trim(note.type) || (language === 'en' ? 'dialog' : '对话框')
    const message = trim(note.message)
    const detail = message === '' ? '' : language === 'en' ? `: ${message}` : `：${message}`
    if (language === 'en') {
      const action = note.decision === 'accepted' ? 'accepted' : 'dismissed'
      return `Aster answered a page ${type} dialog (${action})${detail}`
    }
    const action = note.decision === 'accepted' ? '已接受' : '已关闭'
    return `Aster 已代答页面 ${type} 弹窗（${action}）${detail}`
  }
  const origin = trim(note.origin)
  const permission = trim(note.permission)
  const remembered = note.remembered
  if (language === 'en') {
    const decision = note.decision === 'allowed' ? 'allowed' : 'denied'
    return remembered
      ? `Aster used the remembered site permission (${permission}, ${decision}) for ${origin}`
      : `Aster ${decision} ${permission} for ${origin} on its own tab (not remembered)`
  }
  const decision = note.decision === 'allowed' ? '允许' : '拒绝'
  return remembered
    ? `Aster 按已记住的站点权限${decision} ${origin} 使用 ${permission}`
    : `Aster 在自己的标签上${decision}了 ${origin} 的 ${permission} 请求（不记住）`
}
